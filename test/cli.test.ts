import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { main, type Io } from '../src/cli.js';
import { readJournal } from '../src/state/journal.js';
import { quarantine } from '../src/state/quarantine.js';
import { makeHome } from './helpers/fixtures.js';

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

async function agedFolder(claudeDir: string): Promise<string> {
  const aged = join(claudeDir, 'debug', 'old');
  await mkdir(aged, { recursive: true });
  await writeFile(join(aged, 'f'), 'x');
  const old = new Date('2020-01-01T00:00:00Z');
  await utimes(aged, old, old);
  await utimes(join(aged, 'f'), old, old);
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
    expect(res.out).toContain('Done: 1 item(s)');
    expect(res.code).toBe(0);
    expect(await exists(aged)).toBe(false);
  });

  it('clean does nothing on anything but yes', async () => {
    const { call, home } = await setup('maybe\n');
    const aged = await agedFolder(home.paths.claudeDir);
    const res = await call('clean', '--all-safe', '--offline');
    expect(res.code).toBe(0);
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

  it('purge removes quarantined items after confirmation', async () => {
    const { call, home } = await setup('y\n');
    const folder = join(dirname(home.paths.home), 'fresh');
    await mkdir(folder);
    await quarantine(
      home.paths,
      {
        id: 'q2',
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
    const res = await call('purge');
    expect(res.out).toContain('q2');
    expect(await exists(join(home.paths.dataDir, 'quarantine', 'q2'))).toBe(false);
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
    expect(res.out).toContain('kept pin: contains Claude memory with nowhere to merge');
  });

  it('unknown commands and missing ids exit 1', async () => {
    const { call } = await setup();
    expect((await call('show', 'nope', '--offline')).code).toBe(1);
    expect((await call('clean')).code).toBe(1);
    expect((await call('bogus')).code).toBe(1);
  });
});
