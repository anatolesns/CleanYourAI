import { spawn } from 'node:child_process';
import { chmod, lutimes, mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/config.js';
import { run } from '../src/core/exec.js';
import type { Ctx, Runner } from '../src/core/types.js';
import { scan, scanOne } from '../src/scan/index.js';
import { archiveSessions } from '../src/state/archive.js';
import { addSkip } from '../src/state/skips.js';
import { git, makeHome, makeRepo } from './helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const NOW = new Date('2030-01-01T00:00:00Z');

async function setup(sources: string[] = []) {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const calls: string[][] = [];
  const runner: Runner = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh' || cmd === 'glab') {
      return Promise.resolve({
        code: 0,
        stdout: '[]',
        stderr: '',
        timedOut: false,
        missing: false,
      });
    }
    return run(cmd, args, opts);
  };
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS, sources },
    now: () => NOW,
    run: runner,
  };
  return { home, ctx, calls, root: dirname(home.paths.home) };
}

async function session(projectsDir: string, name: string, cwd: string | null) {
  const dir = join(projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify(cwd === null ? {} : { cwd })}\n`);
  const old = new Date('2029-01-01');
  await utimes(join(dir, 's.jsonl'), old, old);
  return dir;
}

async function age(path: string) {
  const old = new Date('2029-01-01');
  await utimes(path, old, old);
}

async function repoWithWorktrees(ctxPaths: Parameters<typeof session>[0], root: string) {
  const repo = await makeRepo(root);
  const pushed = await repo.addWorktree('pushed');
  await git(pushed, 'push', '-q', '-u', 'origin', 'pushed');
  await age(join(pushed, 'README.md'));
  const dirty = await repo.addWorktree('dirty');
  await writeFile(join(dirty, 'wip.txt'), 'wip');
  await age(join(dirty, 'README.md'));
  await session(ctxPaths, '-main', repo.main);
  return { repo, pushed, dirty };
}

describe('scan', () => {
  it('finds a pushed idle worktree as safe and a dirty one as keep', async () => {
    const { ctx, root } = await setup();
    const { pushed, dirty } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const result = await scan(ctx, { offline: true });
    const byPath = Object.fromEntries(result.items.map((i) => [i.path, i]));
    expect(result.schemaVersion).toBe(1);
    expect(result.generatedAt).toBe(NOW.toISOString());
    expect(result.archives).toEqual({ count: 0, bytes: 0 });
    expect(byPath[pushed]?.kind).toBe('worktree');
    expect(byPath[pushed]?.verdict).toBe('safe');
    expect(byPath[pushed]?.worktree?.branch).toBe('pushed');
    expect(byPath[dirty]?.verdict).toBe('keep');
    expect(byPath[pushed]?.group).toBe('now');
    expect(byPath[pushed]?.blockers).toEqual([]);
    expect(byPath[dirty]?.group).toBe('keep');
    expect(byPath[dirty]?.blockers?.map((b) => b.check)).toEqual(['uncommitted']);
  });

  it('reports orphan session dirs as safe and attaches sessions to their worktree', async () => {
    const { ctx, root } = await setup();
    const { pushed } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const orphan = await session(ctx.paths.projectsDir, '-gone', '/nonexistent/gone');
    const unknown = await session(ctx.paths.projectsDir, '-nocwd', null);
    const attached = await session(ctx.paths.projectsDir, '-pushed', pushed);
    const { items } = await scan(ctx, { offline: true });
    const byPath = Object.fromEntries(items.map((i) => [i.path, i]));
    expect(byPath[orphan]?.kind).toBe('session-dir');
    expect(byPath[orphan]?.verdict).toBe('safe');
    expect(byPath[orphan]?.evidence[0]).toMatchObject({
      check: 'cwd',
      detail: 'folder /nonexistent/gone no longer exists',
    });
    expect(byPath[unknown]?.verdict).toBe('check');
    expect(byPath[attached]).toBeUndefined();
    expect(byPath[pushed]?.sessionDirs).toEqual([attached]);
  });

  it('reports real archive stats', async () => {
    const { ctx } = await setup();
    const dir = await session(ctx.paths.projectsDir, '-old', '/gone');
    await archiveSessions(
      ctx,
      'a1',
      [{ dir, cwd: '/gone', lastActivity: null, memoryFiles: [] }],
      false,
    );
    const { archives } = await scan(ctx, { offline: true });
    expect(archives.count).toBe(1);
    expect(archives.bytes).toBeGreaterThan(0);
  });

  it('a corrupt archive index is reported without failing the scan', async () => {
    const { ctx } = await setup();
    const dir = join(ctx.paths.dataDir, 'archives');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.json'), 'garbage');
    const { archives } = await scan(ctx, { offline: true });
    expect(archives.count).toBe(0);
    expect(archives.bytes).toBe(0);
    expect(archives.error).toContain(join(dir, 'index.json'));
  });

  it('offline skips fetch and forge, forge evidence is unknown', async () => {
    const { ctx, calls, root } = await setup();
    await repoWithWorktrees(ctx.paths.projectsDir, root);
    const offline = await scan(ctx, { offline: true });
    expect(calls.some((c) => c[0] === 'git' && c[1] === 'fetch')).toBe(false);
    expect(calls.some((c) => c[0] === 'gh' || c[0] === 'glab')).toBe(false);
    const wt = offline.items.find((i) => i.kind === 'worktree');
    expect(wt?.evidence.find((e) => e.check === 'review')?.status).toBe('unknown');
    const online = await scan(ctx, { offline: false });
    expect(calls.filter((c) => c[0] === 'git' && c[1] === 'fetch')).toHaveLength(1);
    expect(Object.keys(online.lastFetch)).toHaveLength(1);
    expect(Object.values(online.lastFetch)[0]).toMatch(/^\d{4}-/);
  });

  it('a skipped item is hidden for 30 days unless it grows by half', async () => {
    const { ctx, root } = await setup();
    const { pushed } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const first = await scan(ctx, { offline: true });
    const item = first.items.find((i) => i.path === pushed);
    if (!item) throw new Error('missing');
    await addSkip(ctx.paths, item, NOW);
    const hidden = await scan(ctx, { offline: true });
    expect(hidden.items.some((i) => i.path === pushed)).toBe(false);
    expect(hidden.skipped).toBe(1);
    const shown = await scan(ctx, { offline: true, includeSkipped: true });
    expect(shown.items.some((i) => i.path === pushed)).toBe(true);
    expect(await scanOne(ctx, item.id, { offline: true })).not.toBeNull();
    await addSkip(
      ctx.paths,
      { ...item, sizeBytes: Math.max(1, Math.floor(item.sizeBytes / 2)) },
      NOW,
    );
    const grown = await scan(ctx, { offline: true });
    expect(grown.items.some((i) => i.path === pushed)).toBe(true);
  });

  it('worktree of a deleted main repo appears as check', async () => {
    const { ctx, root } = await setup([]);
    const repo = await makeRepo(root);
    const wt = await repo.addWorktree('lost');
    await rm(repo.main, { recursive: true });
    ctx.settings.sources = [root];
    const { items } = await scan(ctx, { offline: true });
    const item = items.find((i) => i.path === wt);
    expect(item?.kind).toBe('worktree');
    expect(item?.verdict).toBe('check');
    expect(item?.worktree).toEqual({ repoPath: null, remoteUrl: null, branch: null, head: '' });
  });

  it('classifies main clones in sources as worktree items and plain dirs by age', async () => {
    const { ctx, root } = await setup();
    const repo = await makeRepo(root);
    const plain = join(root, 'src', 'plain');
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, 'a'), 'x');
    await age(join(plain, 'a'));
    await age(plain);
    ctx.settings.sources = [root, join(root, 'src')];
    const { items } = await scan(ctx, { offline: true });
    const main = items.find((i) => i.path === repo.main);
    expect(main?.kind).toBe('worktree');
    expect(main?.worktree?.repoPath).toBe(repo.main);
    const p = items.find((i) => i.path === plain);
    expect(p?.kind).toBe('user-dir');
    expect(p?.verdict).toBe('safe');
  });

  it('output is sorted by size, desc', async () => {
    const { ctx, root } = await setup();
    await repoWithWorktrees(ctx.paths.projectsDir, root);
    await session(ctx.paths.projectsDir, '-gone', '/nonexistent/gone');
    await writeFile(join(ctx.paths.projectsDir, '-gone', 'big.bin'), Buffer.alloc(300_000));
    const { items } = await scan(ctx, { offline: true });
    const sizes = items.map((i) => i.sizeBytes);
    expect(sizes.length).toBeGreaterThan(2);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  });

  it('scan --json items carry group and blockers; scanOne too', async () => {
    const { ctx, root } = await setup();
    const { dirty } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const result = await scan(ctx, { offline: true });
    const parsed = JSON.parse(JSON.stringify(result));
    expect(parsed.schemaVersion).toBe(1);
    for (const i of parsed.items) {
      expect(typeof i.group).toBe('string');
      expect(Array.isArray(i.blockers)).toBe(true);
    }
    const id = result.items.find((i) => i.path === dirty)?.id ?? '';
    expect((await scanOne(ctx, id, { offline: true }))?.group).toBe('keep');
  });

  it('scanOne returns the item by id without fetching, null when unknown', async () => {
    const { ctx, calls, root } = await setup();
    const { pushed } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const all = await scan(ctx, { offline: true });
    const id = all.items.find((i) => i.path === pushed)?.id ?? '';
    calls.length = 0;
    const one = await scanOne(ctx, id, { offline: false });
    expect(one?.path).toBe(pushed);
    expect(calls.some((c) => c[0] === 'git' && c[1] === 'fetch')).toBe(false);
    expect(await scanOne(ctx, 'nope', { offline: true })).toBeNull();
  });

  it('session dir in use is keep, with memory noted and still safe when idle', async () => {
    const { ctx } = await setup();
    const dir = await session(ctx.paths.projectsDir, '-gone', '/nonexistent/gone');
    await mkdir(join(dir, 'memory'));
    await writeFile(join(dir, 'memory', 'a.md'), 'm');
    await writeFile(join(dir, 'memory', 'b.md'), 'm');
    const idle = (await scan(ctx, { offline: true })).items.find((i) => i.path === dir);
    expect(idle?.verdict).toBe('safe');
    expect(idle?.evidence.find((e) => e.check === 'memory')).toEqual({
      check: 'memory',
      status: 'ok',
      detail: '2 memory files, will be kept',
    });
    const child = spawn('sleep', ['30'], { cwd: dir });
    try {
      const busy = (await scan(ctx, { offline: true })).items.find((i) => i.path === dir);
      expect(busy?.verdict).toBe('keep');
      expect(busy?.evidence.find((e) => e.check === 'in-use')?.status).toBe('fail');
    } finally {
      child.kill();
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    'an unreadable cwd parent is check with unknown evidence, not orphan',
    async () => {
      const { ctx, root } = await setup();
      const locked = join(root, 'locked');
      await mkdir(join(locked, 'child'), { recursive: true });
      const dir = await session(ctx.paths.projectsDir, '-locked', join(locked, 'child'));
      await chmod(locked, 0);
      try {
        const item = (await scan(ctx, { offline: true })).items.find((i) => i.path === dir);
        expect(item?.verdict).toBe('check');
        expect(item?.evidence[0]?.status).toBe('unknown');
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it('a recent attached session keeps an otherwise idle worktree from being safe', async () => {
    const { ctx, root } = await setup();
    const { pushed } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const dir = await session(ctx.paths.projectsDir, '-pushed', pushed);
    const recent = new Date(NOW.getTime() - 3600_000);
    await utimes(join(dir, 's.jsonl'), recent, recent);
    const item = (await scan(ctx, { offline: true })).items.find((i) => i.path === pushed);
    expect(item?.verdict).toBe('check');
    expect(item?.lastUsed).toBe(recent.toISOString());
  });

  it('a worktree in use by a process is keep', async () => {
    const { ctx, root } = await setup();
    const { pushed } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const child = spawn('sleep', ['30'], { cwd: pushed });
    try {
      const item = (await scan(ctx, { offline: true })).items.find((i) => i.path === pushed);
      expect(item?.verdict).toBe('keep');
      expect(item?.evidence.find((e) => e.check === 'in-use')?.detail).toContain(
        `sleep (pid ${child.pid})`,
      );
    } finally {
      child.kill();
    }
  });

  it('git temp files use a 1 hour limit', async () => {
    const { ctx, root } = await setup();
    const repo = await makeRepo(root);
    await session(ctx.paths.projectsDir, '-main', repo.main);
    const objects = join(repo.main, '.git', 'objects');
    const young = join(objects, 'tmp_pack_young');
    const old = join(objects, 'tmp_pack_old');
    await writeFile(young, 'x');
    await writeFile(old, 'x');
    await utimes(young, new Date(NOW.getTime() - 1800_000), new Date(NOW.getTime() - 1800_000));
    await utimes(old, new Date(NOW.getTime() - 7200_000), new Date(NOW.getTime() - 7200_000));
    const { items } = await scan(ctx, { offline: true });
    expect(items.find((i) => i.path === young)?.verdict).toBe('check');
    expect(items.find((i) => i.path === old)?.verdict).toBe('safe');
  });

  it('claude-aged and claude-tmp items switch to safe around 30 days', async () => {
    const { ctx } = await setup();
    const day = 24 * 3600_000;
    const at = async (path: string, days: number) => {
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'f'), 'x');
      const t = new Date(NOW.getTime() - days * day);
      await utimes(join(path, 'f'), t, t);
      await utimes(path, t, t);
    };
    const agedOld = join(ctx.paths.claudeDir, 'debug', 'old');
    const agedNew = join(ctx.paths.claudeDir, 'debug', 'new');
    const tmpOld = join(ctx.paths.tmpRoots[0] ?? '', 'claude-old');
    const tmpNew = join(ctx.paths.tmpRoots[0] ?? '', 'claude-new');
    await Promise.all([at(agedOld, 31), at(agedNew, 29), at(tmpOld, 31), at(tmpNew, 29)]);
    const { items } = await scan(ctx, { offline: true });
    const verdict = (p: string) => items.find((i) => i.path === p)?.verdict;
    expect([verdict(agedOld), verdict(agedNew)]).toEqual(['safe', 'check']);
    expect([verdict(tmpOld), verdict(tmpNew)]).toEqual(['safe', 'check']);
    expect(items.find((i) => i.path === agedOld)?.kind).toBe('claude-aged');
    expect(items.find((i) => i.path === tmpOld)?.kind).toBe('claude-tmp');
  });

  it('links a Claude temp folder to the project of the session folder with its name', async () => {
    const { ctx } = await setup();
    await session(ctx.paths.projectsDir, '-proj-app', '/proj/app');
    const own = join(ctx.paths.tmpRoots[0] ?? '', `claude-${ctx.paths.uid}`);
    await mkdir(join(own, '-proj-app'), { recursive: true });
    await mkdir(join(own, 'other'), { recursive: true });
    const { items } = await scan(ctx, { offline: true });
    expect(items.find((i) => i.path === join(own, '-proj-app'))?.cwd).toBe('/proj/app');
    expect(items.find((i) => i.path === join(own, 'other'))?.cwd).toBeUndefined();
  });
});

async function ageTree(dir: string, when: Date) {
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    await lutimes(join(e.parentPath, e.name), when, when);
  }
  await utimes(dir, when, when);
}

describe('user-dir containing git working trees', () => {
  const OLD = new Date(NOW.getTime() - 68 * 24 * 3600_000);

  it('a user-dir holding a dirty linked worktree is keep, never safe', async () => {
    const { ctx, root } = await setup();
    const repo = await makeRepo(root);
    await session(ctx.paths.projectsDir, '-main', repo.main);
    const src = join(root, 'src');
    const tools = join(src, 'tools');
    await mkdir(tools, { recursive: true });
    const wt = join(tools, 'wt');
    await git(repo.main, 'worktree', 'add', '-q', '-b', 'wt', wt);
    await writeFile(join(wt, 'wip.txt'), 'wip');
    await ageTree(src, OLD);
    ctx.settings.sources = [src];
    const { items } = await scan(ctx, { offline: true });
    expect(items.find((i) => i.path === wt)?.verdict).toBe('keep');
    const dir = items.find((i) => i.path === tools);
    expect(dir?.kind).toBe('user-dir');
    expect(dir?.verdict).toBe('keep');
    expect(dir?.evidence).toEqual(
      expect.arrayContaining([
        { check: 'git-trees', status: 'fail', detail: `contains git working trees: ${wt}` },
        { check: 'contains-keep', status: 'fail', detail: `contains kept items: ${wt}` },
      ]),
    );
    const one = await scanOne(ctx, dir?.id ?? '', { offline: true });
    expect(one?.verdict).toBe('keep');
  });

  it('a source reached through a symlink still sees the kept worktree inside', async () => {
    const { ctx, root } = await setup();
    const repo = await makeRepo(root);
    await session(ctx.paths.projectsDir, '-main', repo.main);
    const tools = join(root, 'real-src', 'tools');
    await mkdir(tools, { recursive: true });
    const wt = join(tools, 'wt');
    await git(repo.main, 'worktree', 'add', '-q', '-b', 'wt', wt);
    await writeFile(join(wt, 'wip.txt'), 'wip');
    await ageTree(join(root, 'real-src'), OLD);
    await symlink(join(root, 'real-src'), join(root, 'src'));
    ctx.settings.sources = [join(root, 'src')];
    const { items } = await scan(ctx, { offline: true });
    const dir = items.find((i) => i.path === join(root, 'src', 'tools'));
    expect(dir?.verdict).toBe('keep');
    expect((await scanOne(ctx, dir?.id ?? '', { offline: true }))?.verdict).toBe('keep');
  });

  it('a user-dir holding a clean git working tree is check', async () => {
    const { ctx, root } = await setup();
    const src = join(root, 'src');
    const proj = join(src, 'tools', 'proj');
    await mkdir(proj, { recursive: true });
    await git(proj, 'init', '-q');
    await ageTree(src, OLD);
    ctx.settings.sources = [src];
    const { items } = await scan(ctx, { offline: true });
    const dir = items.find((i) => i.path === join(src, 'tools'));
    expect(dir?.verdict).toBe('check');
    expect(dir?.evidence).toContainEqual({
      check: 'git-trees',
      status: 'fail',
      detail: `contains git working trees: ${proj}`,
    });
  });

  it('a user-dir inside a git working tree is check', async () => {
    const { ctx, root } = await setup();
    const repo = await makeRepo(root);
    const docs = join(repo.main, 'docs');
    await mkdir(docs);
    await writeFile(join(docs, 'a.md'), 'a');
    await ageTree(docs, OLD);
    ctx.settings.sources = [repo.main];
    const { items } = await scan(ctx, { offline: true });
    const dir = items.find((i) => i.path === docs);
    expect(dir?.verdict).toBe('check');
    expect(dir?.evidence).toContainEqual({
      check: 'git-trees',
      status: 'fail',
      detail: `inside git working tree ${repo.main}`,
    });
  });
});

describe('locked worktrees', () => {
  it('a locked worktree is keep with evidence "locked"', async () => {
    const { ctx, root } = await setup();
    const { pushed } = await repoWithWorktrees(ctx.paths.projectsDir, root);
    const repoMain = join(root, 'main');
    await git(repoMain, 'worktree', 'lock', '--reason', 'on a USB disk', pushed);
    const item = (await scan(ctx, { offline: true })).items.find((i) => i.path === pushed);
    expect(item?.verdict).toBe('keep');
    expect(item?.evidence).toContainEqual({
      check: 'locked',
      status: 'fail',
      detail: 'locked: on a USB disk',
    });
  });

  it('reports progress once per fetched repo and never when offline', async () => {
    const { ctx, root } = await setup();
    await mkdir(join(root, 'a'));
    await mkdir(join(root, 'b'));
    const a = await makeRepo(join(root, 'a'));
    const b = await makeRepo(join(root, 'b'));
    await session(ctx.paths.projectsDir, '-a', a.main);
    await session(ctx.paths.projectsDir, '-b', b.main);
    const seen: Array<[number, number, string]> = [];
    await scan(ctx, { offline: false, onProgress: (d, t, r) => void seen.push([d, t, r]) });
    expect(seen.map(([d, t]) => [d, t])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(seen.map(([, , r]) => r).sort()).toEqual([a.main, b.main].sort());
    const off: unknown[] = [];
    await scan(ctx, { offline: true, onProgress: () => void off.push(1) });
    expect(off).toEqual([]);
    await scan(ctx, {
      offline: false,
      onProgress: () => {
        throw new Error('boom');
      },
    });
  });
});
