import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, type Io } from '../src/cli/main.js';
import { run } from '../src/core/exec.js';
import { createInterrupt } from '../src/core/interrupt.js';
import type { Runner } from '../src/core/types.js';
import { readJournal } from '../src/state/journal.js';
import { quarantine } from '../src/state/quarantine.js';
import { git, makeHome, makeRepo } from './helpers/fixtures.js';

const ui = vi.hoisted(() => ({ loads: 0, runs: 0 }));
vi.mock('../src/ui/run.js', () => {
  ui.loads += 1;
  return {
    runUi: () => {
      ui.runs += 1;
      return Promise.resolve(0);
    },
  };
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function setup(input = '', isTTY = true) {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const stdin = new PassThrough();
  stdin.end(input);
  const out: string[] = [];
  const errs: string[] = [];
  const sink = (lines: string[]): PassThrough => {
    const s = new PassThrough();
    s.on('data', (c: Buffer) => lines.push(c.toString()));
    return s;
  };
  const io: Io = {
    stdin,
    stdout: sink(out),
    stderr: sink(errs),
    isTTY,
    env: home.env,
    uid: 1000,
    now: () => new Date('2030-01-01T00:00:00Z'),
  };
  const call = async (...argv: string[]) => {
    out.length = 0;
    errs.length = 0;
    const code = await main(argv, io);
    await new Promise((r) => setImmediate(r));
    return { code, out: out.join(''), err: errs.join('') };
  };
  return { home, io, call };
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

async function agedFolder(
  claudeDir: string,
  name = 'old',
  when = new Date('2020-01-01T00:00:00Z'),
): Promise<string> {
  const aged = join(claudeDir, 'debug', name);
  await mkdir(aged, { recursive: true });
  await writeFile(join(aged, 'f'), 'x');
  await utimes(aged, when, when);
  await utimes(join(aged, 'f'), when, when);
  return aged;
}

describe('cli', () => {
  it('scan --json prints only valid JSON with schemaVersion 1', async () => {
    const { call } = await setup();
    const res = await call('scan', '--offline', '--json');
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toMatchObject({ schemaVersion: 1, items: [] });
  });

  it('scan prints text with the archives line', async () => {
    const { call } = await setup();
    const res = await call('scan', '--offline');
    expect(res.out).toContain('Archives: 0');
  });

  it('clean refuses without a TTY and exits 2', async () => {
    const { call, home } = await setup('y\n', false);
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--offline');
    expect(res.code).toBe(2);
    expect(res.err).toContain('interactive terminal');
    expect(await exists(aged)).toBe(true);
  });

  it('clean --dry-run changes nothing', async () => {
    const { call, home } = await setup('', false);
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--dry-run', '--offline');
    expect(res.code).toBe(0);
    expect(res.out).toContain('quarantine');
    expect(await exists(aged)).toBe(true);
    expect(await readJournal(home.paths)).toEqual([]);
  });

  it('clean asks to proceed and cleans on yes', async () => {
    const { call, home } = await setup('YES\n');
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--offline');
    expect(res.out).toContain('Proceed? [y/N]');
    expect(res.out).toMatch(/Done: 1 item\(s\), freed 0 B, moved to quarantine [\d.]+ k?B/);
    expect(res.code).toBe(0);
    expect(await exists(aged)).toBe(false);
  });

  it('clean does nothing on anything but yes', async () => {
    const { call, home } = await setup('maybe\n');
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--offline');
    expect(res.code).toBe(0);
    expect(res.out).toContain('quarantine');
    expect(res.out).toContain('Proceed? [y/N]');
    expect(res.out).toContain('Nothing was changed.');
    expect(await exists(aged)).toBe(true);
    expect(await readJournal(home.paths)).toEqual([]);
  });

  it('a check item answered n is kept while a safe item in the same run is cleaned', async () => {
    const { call, home } = await setup('y\nn\n');
    const safe = await agedFolder(home.paths.claudeDir, 'old');
    const check = await agedFolder(
      home.paths.claudeDir,
      'recent',
      new Date('2029-12-25T00:00:00Z'),
    );
    const items = JSON.parse((await call('scan', '--offline', '--json')).out).items;
    const checkId = items.find((i: { path: string }) => i.path === check).id;
    const res = await call(
      'clean',
      '--offline',
      checkId,
      items.find((i: { path: string }) => i.path === safe).id,
    );
    expect(res.out).toContain(`Delete ${check} anyway? [y/N]`);
    expect(res.out).toContain(`Aborted ${checkId}: not confirmed`);
    expect(res.code).toBe(1);
    expect(await exists(check)).toBe(true);
    expect(await exists(safe)).toBe(false);
  });

  it('clean --ignore-age previews the ignored age and cleans a recent item after confirmation', async () => {
    const { call, home } = await setup('y\ny\n');
    const recent = await agedFolder(
      home.paths.claudeDir,
      'recent',
      new Date('2029-12-25T00:00:00Z'),
    );
    const id = JSON.parse((await call('scan', '--offline', '--json')).out).items[0].id;
    const res = await call('clean', '--offline', '--ignore-age', id);
    expect(res.out).toContain('age ignored (used 7 d ago)');
    expect(res.out).toContain(`Delete ${recent} anyway? [y/N]`);
    expect(res.code).toBe(0);
    expect(await exists(recent)).toBe(false);
  });

  it('clean --ignore-age with --all-safe is a usage error', async () => {
    const { call, home } = await setup('y\n');
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--ignore-age', '--offline');
    expect(res.code).toBe(1);
    expect(res.err).toContain('--ignore-age needs item ids, not --all-safe');
    expect(await exists(aged)).toBe(true);
  });

  it('clean --keep-files with --all-safe is a usage error', async () => {
    const { call, home } = await setup('y\n');
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--keep-files', '--offline');
    expect(res.code).toBe(1);
    expect(res.err).toContain('--keep-files needs item ids, not --all-safe');
    expect(await exists(aged)).toBe(true);
  });

  it('clean --keep-files previews the kept files of a worktree', async () => {
    const { call, home } = await setup();
    const repo = await makeRepo(dirname(home.paths.home));
    const sessions = join(home.paths.projectsDir, '-main');
    await mkdir(sessions, { recursive: true });
    await writeFile(join(sessions, 's.jsonl'), `${JSON.stringify({ cwd: repo.main })}\n`);
    const wt = await repo.addWorktree('envy');
    await writeFile(join(wt, '.gitignore'), '.env\n');
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'ignore');
    await git(wt, 'push', '-q', '-u', 'origin', 'envy');
    await writeFile(join(wt, '.env'), 'SECRET=1');
    const items = JSON.parse((await call('scan', '--offline', '--json')).out).items;
    const id = items.find((i: { path: string }) => i.path === wt).id;
    const res = await call('clean', '--offline', '--dry-run', '--keep-files', id);
    expect(res.out).toMatch(/keeps \.env \(\d+(\.\d)? kB, 7 d\)/);
    expect(res.out).not.toContain('restore will not bring back');
    expect(res.code).toBe(0);
  });

  it('a keep item passed to clean is refused and nothing runs', async () => {
    const { call, home } = await setup('y\n');
    const busy = await agedFolder(home.paths.claudeDir);
    const child = spawn('sleep', ['30'], { cwd: busy });
    try {
      await new Promise((r) => child.once('spawn', r));
      const id = JSON.parse((await call('scan', '--offline', '--json')).out).items[0].id;
      const res = await call('clean', '--offline', id);
      expect(res.code).toBe(1);
      expect(res.out).toContain(`${id}: keep:`);
      expect(res.out).not.toContain('Proceed?');
      expect(await exists(busy)).toBe(true);
      expect(await readJournal(home.paths)).toEqual([]);
    } finally {
      child.kill();
    }
  });

  it('show, skip and restore work end to end', async () => {
    const { call, home } = await setup('y\n');
    const aged = await agedFolder(home.paths.claudeDir);
    const id = JSON.parse((await call('scan', '--offline', '--json')).out).items[0].id;
    expect(JSON.parse((await call('show', id, '--offline', '--json')).out).id).toBe(id);
    expect((await call('show', id, '--offline')).out).toContain(aged);
    expect((await call('skip', id)).out).toBe(`Skipped ${id}\n`);
    expect(JSON.parse((await call('scan', '--offline', '--json')).out).items).toEqual([]);
    expect(JSON.parse((await call('scan', '--offline', '--json', '--all')).out).items).toHaveLength(
      1,
    );
    const cleaned = await call('clean', '--offline', id);
    expect(cleaned.code).toBe(0);
    expect(await exists(aged)).toBe(false);
    expect((await call('restore', id, '--dry-run')).out).toBe(`Would restore ${id}\n`);
    expect(await exists(aged)).toBe(false);
    const res = await call('restore', id);
    expect(res.code).toBe(0);
    expect(res.out).toContain('from quarantine');
    expect(await exists(aged)).toBe(true);
  });

  it('expired quarantine and archives are purged at startup, not on --dry-run', async () => {
    const { call, home } = await setup();
    const dir = join(home.paths.dataDir, 'archives');
    await mkdir(join(dir, 'gone'), { recursive: true });
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify([
        {
          id: 'gone',
          originalDirs: ['/x'],
          createdAt: '2020-01-01T00:00:00Z',
          expiresAt: '2020-02-01T00:00:00Z',
          sizeBytes: 10,
          pinnedMemory: false,
        },
      ]),
    );
    await call('clean', '--all-safe', '--dry-run', '--offline');
    expect(await exists(join(dir, 'gone'))).toBe(true);
    await call('scan', '--offline');
    expect(await exists(join(dir, 'gone'))).toBe(false);
    expect((await readJournal(home.paths)).map((e) => e.details?.store)).toEqual(['archives']);
  });

  it('keeps expired entries on --dry-run', async () => {
    const { call, home } = await setup();
    const folder = join(dirname(home.paths.home), 'old-quarantined');
    await mkdir(folder);
    await quarantine(
      home.paths,
      {
        id: 'q1',
        kind: 'claude-aged',
        path: folder,
        sizeBytes: 5,
        partialSize: false,
        lastUsed: null,
        verdict: 'safe',
        evidence: [],
      },
      new Date('2020-01-01T00:00:00Z'),
      7,
    );
    await call('clean', '--all-safe', '--dry-run', '--offline');
    expect(await exists(join(home.paths.dataDir, 'quarantine', 'q1'))).toBe(true);
    await call('list-sources');
    expect(await exists(join(home.paths.dataDir, 'quarantine', 'q1'))).toBe(false);
    expect((await readJournal(home.paths)).map((e) => e.action)).toEqual(['purge']);
  });

  it('restore never purges first: an expired quarantined item can still be restored', async () => {
    const { call, home } = await setup();
    const folder = join(dirname(home.paths.home), 'expired');
    await mkdir(folder);
    await writeFile(join(folder, 'f'), 'x');
    await quarantine(
      home.paths,
      {
        id: 'q9',
        kind: 'claude-aged',
        path: folder,
        sizeBytes: 1,
        partialSize: false,
        lastUsed: null,
        verdict: 'safe',
        evidence: [],
      },
      new Date('2020-01-01T00:00:00Z'),
      7,
    );
    const res = await call('restore', 'q9');
    expect(res.code).toBe(0);
    expect(res.out).toContain('from quarantine');
    expect(await readFile(join(folder, 'f'), 'utf8')).toBe('x');
    expect((await readJournal(home.paths)).map((e) => e.action)).toEqual(['restore']);
  });

  it('add rejects protected and missing paths, remove drops a source', async () => {
    const { call, home } = await setup();
    const protectedRes = await call('add', join(home.paths.claudeDir, 'skills'));
    expect(protectedRes.code).toBe(1);
    expect(protectedRes.err).toContain('protected');
    const missing = await call('add', join(home.paths.home, 'nope'));
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('does not exist');
    const src = join(home.paths.home, 'src');
    await mkdir(src);
    expect((await call('add', src)).code).toBe(0);
    expect((await call('list-sources')).out).toBe(`${src}\n`);
    expect(await readFile(home.paths.configFile, 'utf8')).toContain(src);
    expect((await call('remove', src)).code).toBe(0);
    expect((await call('list-sources')).out).toBe('');
  });

  it('manages rebuildable patterns', async () => {
    const { call } = await setup();
    const bad = await call('rebuildable', 'add', 'config/.env');
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("'config/.env'");
    const generic = await call('rebuildable', 'add', 'docs');
    expect(generic.code).toBe(0);
    expect(generic.err).toContain("warning: 'docs' will be treated as rebuildable");
    await call('rebuildable', 'remove', 'docs');
    expect((await call('rebuildable', 'add', 'playwright-report')).code).toBe(0);
    expect((await call('rebuildable', 'add', 'playwright-report')).code).toBe(0);
    const list = (await call('rebuildable', 'list')).out.split('\n');
    expect(list).toContain('node_modules (default)');
    expect(list.filter((l) => l === 'playwright-report (user)')).toHaveLength(1);
    expect((await call('rebuildable', 'remove', 'playwright-report')).code).toBe(0);
    const missing = await call('rebuildable', 'remove', 'playwright-report');
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('not a rebuildable');
  });

  async function quarantined(home: { paths: Parameters<typeof quarantine>[0] }, id: string) {
    const folder = join(dirname(home.paths.home), id);
    await mkdir(folder);
    await quarantine(
      home.paths,
      {
        id,
        kind: 'claude-aged',
        path: folder,
        sizeBytes: 5,
        partialSize: false,
        lastUsed: null,
        verdict: 'safe',
        evidence: [],
      },
      new Date('2030-01-01T00:00:00Z'),
      7,
    );
    return join(home.paths.dataDir, 'quarantine', id);
  }

  it('purge lists entries and removes them after confirmation', async () => {
    const { call, home } = await setup('y\n');
    const q = await quarantined(home, 'q2');
    const res = await call('purge', 'q2', 'nope');
    expect(res.out).toMatch(/q2 {2}5 B {2}\S+q2 {2}expires 2030-01-08/);
    expect(res.out).toContain('nope: unknown, nothing to purge');
    expect(await exists(q)).toBe(false);
  });

  it('restore and purge refuse an id that could leave the quarantine, touching nothing', async () => {
    const { call, home } = await setup('y\n');
    // a quarantine-like folder next to the quarantine, reachable as ../x
    const outside = join(home.paths.dataDir, 'x');
    const target = join(home.paths.home, 'restored');
    await mkdir(join(outside, 'payload'), { recursive: true });
    await writeFile(
      join(outside, 'manifest.json'),
      JSON.stringify({
        id: 'x',
        originalPath: target,
        movedAt: '2030-01-01T00:00:00Z',
        expiresAt: '2030-01-08T00:00:00Z',
        sizeBytes: 1,
      }),
    );
    for (const bad of ['../x', '..', '.', 'a/b', '']) {
      const res = await call('restore', bad);
      expect(res.code).toBe(1);
      expect(res.err).toContain('invalid id');
    }
    const purged = await call('purge', '../x');
    expect(purged.code).toBe(1);
    expect(purged.err).toContain('invalid id');
    expect(await exists(target)).toBe(false);
    expect(await exists(join(outside, 'payload'))).toBe(true);
    expect(await readJournal(home.paths)).toEqual([]);
  });

  it('purge without a TTY exits 2 and deletes nothing', async () => {
    const { call, home } = await setup('y\n', false);
    const q = await quarantined(home, 'q3');
    expect((await call('purge')).code).toBe(2);
    expect(await exists(q)).toBe(true);
  });

  it('purge answered n deletes nothing', async () => {
    const { call, home } = await setup('n\n');
    const q = await quarantined(home, 'q4');
    const res = await call('purge');
    expect(res.out).toContain('Nothing was changed.');
    expect(await exists(q)).toBe(true);
  });

  it('purge --dry-run changes nothing and never prompts', async () => {
    const { call, home } = await setup('y\n', false);
    const q = await quarantined(home, 'q5');
    const res = await call('purge', '--dry-run');
    expect(res.code).toBe(0);
    expect(res.out).toContain('q5');
    expect(await exists(q)).toBe(true);
  });

  it('purge with only unknown ids exits 0 without prompting', async () => {
    const { call, home } = await setup('');
    await quarantined(home, 'q6');
    const res = await call('purge', 'zzz');
    expect(res.code).toBe(0);
    expect(res.out).toContain('zzz: unknown');
    expect(res.out).not.toContain('[y/N]');
  });

  it('purge --archives reports pinned archives it keeps', async () => {
    const { call, home } = await setup('y\n');
    const dir = join(home.paths.dataDir, 'archives');
    await mkdir(join(dir, 'pin'), { recursive: true });
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify([
        {
          id: 'pin',
          originalDirs: ['/x'],
          createdAt: '2030-01-01T00:00:00Z',
          expiresAt: '2030-03-01T00:00:00Z',
          sizeBytes: 10,
          pinnedMemory: true,
        },
      ]),
    );
    const res = await call('purge', '--archives', 'pin');
    expect(res.out).toContain('kept (contains Claude memory)');
    expect(res.out).toContain('0 archives entries to delete');
    expect(res.out).not.toContain('[y/N]');
  });

  it('show fetches the item repo once, and not with --offline', async () => {
    const { call, home, io } = await setup();
    const repo = await makeRepo(dirname(home.paths.home));
    const sessions = join(home.paths.projectsDir, '-main');
    await mkdir(sessions, { recursive: true });
    await writeFile(join(sessions, 's.jsonl'), `${JSON.stringify({ cwd: repo.main })}\n`);
    const wt = await repo.addWorktree('feat');
    const fetches: string[] = [];
    io.run = (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('fetch')) fetches.push(opts?.cwd ?? '');
      return run(cmd, args, opts);
    };
    const items = JSON.parse((await call('scan', '--offline', '--json')).out).items;
    const id = items.find((i: { path: string }) => i.path === wt).id;
    expect((await call('show', id, '--offline', '--json')).code).toBe(0);
    expect(fetches).toEqual([]);
    const res = await call('show', id, '--json');
    expect(JSON.parse(res.out).id).toBe(id);
    expect(fetches).toEqual([repo.main]);
  });

  it('unknown commands and missing ids exit 1', async () => {
    const { call } = await setup();
    expect((await call('show', 'nope', '--offline')).code).toBe(1);
    expect((await call('clean')).code).toBe(1);
    expect((await call('bogus')).code).toBe(1);
  });

  it.each([
    ['Ctrl-C in the terminal', 130, 'ctrl-c'],
    ['SIGHUP', 129, 'SIGHUP'],
  ] as const)(
    '%s during clean finishes the current item, stops before the next, exits %i',
    async (_, expected, stop) => {
      const home = await makeHome();
      cleanups.push(home.cleanup);
      const repo = await makeRepo(dirname(home.paths.home));
      const sessions = join(home.paths.projectsDir, '-main');
      await mkdir(sessions, { recursive: true });
      await writeFile(join(sessions, 's.jsonl'), `${JSON.stringify({ cwd: repo.main })}\n`);
      for (const name of ['a', 'b']) {
        await git(await repo.addWorktree(name), 'push', '-q', '-u', 'origin', name);
      }
      const stdin = new PassThrough();
      const out: string[] = [];
      const stdout = Object.assign(new PassThrough(), { isTTY: true });
      stdout.on('data', (c: Buffer) => out.push(c.toString()));
      const errs: string[] = [];
      const exits: number[] = [];
      const interrupt = createInterrupt({ warn: (t) => errs.push(t), exit: (c) => exits.push(c) });
      const ctrlC: Runner = (cmd, args, opts) => {
        if (cmd === 'git' && args.includes('remove')) {
          if (stop === 'ctrl-c') stdin.write('\x03');
          else interrupt.onSignal(stop);
        }
        return run(cmd, args, opts);
      };
      stdin.write('y\r');
      const code = await main(['clean', '--all-safe', '--offline'], {
        stdin,
        stdout,
        stderr: new PassThrough(),
        isTTY: true,
        env: home.env,
        uid: 1000,
        now: () => new Date('2030-01-01T00:00:00Z'),
        run: ctrlC,
        interrupt,
      });
      const journal = await readJournal(home.paths);
      expect(journal.map((e) => e.action)).toEqual(['remove-worktree']);
      expect(code).toBe(expected);
      expect(exits).toEqual([]);
      expect(errs.join('')).toContain('finishing the current item');
      expect(out.join('')).toMatch(/Done: 1 item\(s\)/);
      expect(out.join('')).toMatch(/Aborted \S+: interrupted/);
    },
  );
});

describe('cli launch of the interface', () => {
  beforeEach(() => {
    vi.resetModules();
    ui.loads = 0;
    ui.runs = 0;
  });

  const launch = async (isTTY: boolean, stdoutTTY: boolean, ...argv: string[]) => {
    const { io } = await setup('', isTTY);
    const out: string[] = [];
    const errs: string[] = [];
    io.stdout.on('data', (c: Buffer) => out.push(c.toString()));
    io.stderr.on('data', (c: Buffer) => errs.push(c.toString()));
    if (stdoutTTY) Object.assign(io.stdout, { isTTY: true });
    const fresh = await import('../src/cli/main.js');
    const code = await fresh.main(argv, io);
    await new Promise((r) => setImmediate(r));
    return { code, out: out.join(''), err: errs.join('') };
  };

  it('prints help with code 0 and never loads the interface without a terminal', async () => {
    for (const [stdin, stdout] of [
      [false, false],
      [true, false],
      [false, true],
    ] as const) {
      const res = await launch(stdin, stdout);
      expect(res.code).toBe(0);
      expect(res.out).toContain('Usage: cya');
    }
    expect(ui.loads).toBe(0);
  });

  it('opens the interface with no argument on a terminal', async () => {
    const res = await launch(true, true);
    expect(res.code).toBe(0);
    expect(res.out).not.toContain('Usage: cya');
    expect(ui).toEqual({ loads: 1, runs: 1 });
  });

  it('cya ui refuses without a terminal and opens with one', async () => {
    const refused = await launch(false, false, 'ui');
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('interactive terminal');
    expect(ui.loads).toBe(0);
    expect((await launch(true, true, 'ui')).code).toBe(0);
    expect(ui.runs).toBe(1);
  });
});
