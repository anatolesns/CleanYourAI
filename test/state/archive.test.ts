import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import type { SessionDir } from '../../src/detect/claude-projects.js';
import {
  archiveSessions,
  archiveStats,
  purgeArchives,
  restoreArchive,
} from '../../src/state/archive.js';
import { makeHome } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const DAY = 24 * 3600 * 1000;
const t0 = new Date('2026-12-01T00:00:00Z');

async function setup(now = t0, runner: Runner = run) {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const ctx: Ctx = { paths: home.paths, settings: DEFAULT_SETTINGS, now: () => now, run: runner };
  return { ctx, paths: home.paths };
}

async function session(projectsDir: string, name: string): Promise<SessionDir> {
  const dir = join(projectsDir, name);
  await mkdir(join(dir, 'memory'), { recursive: true });
  await writeFile(join(dir, 'a.jsonl'), '{"cwd":"/x"}\n');
  await writeFile(join(dir, 'memory', 'm.md'), 'mem');
  return { dir, cwd: '/x', lastActivity: null, memoryFiles: ['m.md'] };
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

type IndexEntry = { id: string; pinnedMemory: boolean; expiresAt: string; sizeBytes: number };

async function readIndex(paths: { dataDir: string }): Promise<IndexEntry[]> {
  const data: unknown = JSON.parse(
    await readFile(join(paths.dataDir, 'archives', 'index.json'), 'utf8'),
  );
  if (!Array.isArray(data)) throw new Error('index is not an array');
  return data;
}

describe('archives', () => {
  it('archives then restores a session dir named "-home-x y"', async () => {
    const { ctx, paths } = await setup();
    const s = await session(paths.projectsDir, '-home-x y');
    await archiveSessions(ctx, 'id1', [s], false);
    expect(await exists(s.dir)).toBe(false);
    const idx = await readIndex(paths);
    expect(idx).toHaveLength(1);
    expect(idx[0]?.sizeBytes).toBeGreaterThan(0);
    expect(idx[0]?.pinnedMemory).toBe(false);
    expect(await archiveStats(paths)).toEqual({ count: 1, bytes: idx[0]?.sizeBytes });

    const restored = await restoreArchive(ctx, 'id1');
    expect(restored).toEqual([s.dir]);
    expect(await readFile(join(s.dir, 'memory', 'm.md'), 'utf8')).toBe('mem');
    expect(await readIndex(paths)).toEqual([]);
    expect(await exists(join(paths.dataDir, 'archives', 'id1'))).toBe(false);
  });

  it('archives expire after archiveDays, pinned ones never', async () => {
    const { ctx, paths } = await setup();
    const a = await session(paths.projectsDir, '-a');
    const b = await session(paths.projectsDir, '-b');
    await archiveSessions(ctx, 'plain', [a], false);
    await archiveSessions(ctx, 'pinned', [b], true);
    const idx = await readIndex(paths);
    expect(idx.find((e) => e.id === 'pinned')?.pinnedMemory).toBe(true);
    expect(idx.find((e) => e.id === 'plain')?.expiresAt).toBe(
      new Date(t0.getTime() + 90 * DAY).toISOString(),
    );

    const early = { ...ctx, now: () => new Date(t0.getTime() + 89 * DAY) };
    expect(await purgeArchives(early, { onlyExpired: true })).toBe(0);
    const late = { ...ctx, now: () => new Date(t0.getTime() + 400 * DAY) };
    expect(await purgeArchives(late, { onlyExpired: true })).toBeGreaterThan(0);
    expect((await readIndex(paths)).map((e) => e.id)).toEqual(['pinned']);
  });

  it('purge --archives with ids removes before expiry but never a pinned one', async () => {
    const { ctx, paths } = await setup();
    await archiveSessions(ctx, 'plain', [await session(paths.projectsDir, '-a')], false);
    await archiveSessions(ctx, 'pinned', [await session(paths.projectsDir, '-b')], true);
    const refused: string[] = [];
    const freed = await purgeArchives(ctx, {
      ids: ['plain', 'pinned'],
      onlyExpired: false,
      onPinned: (id) => refused.push(id),
    });
    expect(freed).toBeGreaterThan(0);
    expect(refused).toEqual(['pinned']);
    expect((await readIndex(paths)).map((e) => e.id)).toEqual(['pinned']);
    expect(await exists(join(paths.dataDir, 'archives', 'pinned', '-b.tar.gz'))).toBe(true);
  });

  it('keeps the original and leaves no trace when tar fails', async () => {
    const failing: Runner = (cmd, args, opts) =>
      args.includes('-czf')
        ? Promise.resolve({ code: 2, stdout: '', stderr: 'boom', timedOut: false, missing: false })
        : run(cmd, args, opts);
    const { ctx, paths } = await setup(t0, failing);
    const s = await session(paths.projectsDir, '-a');
    await expect(archiveSessions(ctx, 'id', [s], false)).rejects.toThrow(/boom/);
    expect(await exists(join(s.dir, 'memory', 'm.md'))).toBe(true);
    expect(await exists(join(paths.dataDir, 'archives', 'id'))).toBe(false);
    expect(await exists(join(paths.dataDir, 'archives', 'index.json'))).toBe(false);
  });

  it('keeps the original when verification fails', async () => {
    const noList: Runner = (cmd, args, opts) =>
      args.includes('-tzf')
        ? Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false, missing: false })
        : run(cmd, args, opts);
    const { ctx, paths } = await setup(t0, noList);
    const s = await session(paths.projectsDir, '-a');
    await expect(archiveSessions(ctx, 'id', [s], false)).rejects.toThrow(/verif/i);
    expect(await exists(s.dir)).toBe(true);
    expect(await exists(join(paths.dataDir, 'archives', 'id'))).toBe(false);
  });

  it('keeps the first archive intact when a later dir fails', async () => {
    let n = 0;
    const second: Runner = (cmd, args, opts) =>
      args.includes('-czf') && ++n === 2
        ? Promise.resolve({ code: 2, stdout: '', stderr: 'boom', timedOut: false, missing: false })
        : run(cmd, args, opts);
    const { ctx, paths } = await setup(t0, second);
    const a = await session(paths.projectsDir, '-a');
    const b = await session(paths.projectsDir, '-b');
    await expect(archiveSessions(ctx, 'id', [a, b], false)).rejects.toThrow();
    expect(await exists(a.dir)).toBe(true);
    expect(await exists(b.dir)).toBe(true);
    expect(await exists(join(paths.dataDir, 'archives', 'id'))).toBe(false);
    expect(await exists(join(paths.dataDir, 'archives', 'index.json'))).toBe(false);
  });

  it('refuses to restore when a destination exists and changes nothing', async () => {
    const { ctx, paths } = await setup();
    const s = await session(paths.projectsDir, '-a');
    await archiveSessions(ctx, 'id', [s], false);
    await mkdir(s.dir);
    await expect(restoreArchive(ctx, 'id')).rejects.toThrow(/exists/);
    expect(await readdir(s.dir)).toEqual([]);
    expect(await readIndex(paths)).toHaveLength(1);
  });

  it('removes partial destinations and keeps the archive when extraction fails', async () => {
    const { ctx, paths } = await setup();
    const s = await session(paths.projectsDir, '-a');
    await archiveSessions(ctx, 'id', [s], false);
    const failing: Runner = (cmd, args, opts) =>
      args.includes('-xzf')
        ? run(cmd, args, opts).then(() => ({
            code: 2,
            stdout: '',
            stderr: 'late failure',
            timedOut: false,
            missing: false,
          }))
        : run(cmd, args, opts);
    await expect(restoreArchive({ ...ctx, run: failing }, 'id')).rejects.toThrow(/late failure/);
    expect(await exists(s.dir)).toBe(false);
    expect(await readIndex(paths)).toHaveLength(1);
    expect(await exists(join(paths.dataDir, 'archives', 'id', '-a.tar.gz'))).toBe(true);
  });

  it('rejects bad ids, empty lists and duplicate basenames', async () => {
    const { ctx, paths } = await setup();
    const a = await session(paths.projectsDir, '-a');
    await expect(archiveSessions(ctx, '../x', [a], false)).rejects.toThrow(/Invalid/);
    await expect(archiveSessions(ctx, 'a/b', [a], false)).rejects.toThrow(/Invalid/);
    await expect(archiveSessions(ctx, 'id', [], false)).rejects.toThrow(/Nothing/);
    const twin = { ...a, dir: join(paths.projectsDir, 'sub', '-a') };
    await expect(archiveSessions(ctx, 'id', [a, twin], false)).rejects.toThrow(/same name/);
    expect(await exists(a.dir)).toBe(true);
  });

  it('a corrupt index makes stats throw naming the path and is never overwritten', async () => {
    const { ctx, paths } = await setup();
    const file = join(paths.dataDir, 'archives', 'index.json');
    await mkdir(join(paths.dataDir, 'archives'), { recursive: true });
    await writeFile(file, '{not json');
    await expect(archiveStats(paths)).rejects.toThrow(file);
    const a = await session(paths.projectsDir, '-a');
    await expect(archiveSessions(ctx, 'id', [a], false)).rejects.toThrow(file);
    expect(await readFile(file, 'utf8')).toBe('{not json');
    expect(await exists(a.dir)).toBe(true);
  });

  it('an index entry whose id could leave the archives is corrupt and purges nothing', async () => {
    const { ctx, paths } = await setup();
    const file = join(paths.dataDir, 'archives', 'index.json');
    await mkdir(join(paths.dataDir, 'archives'), { recursive: true });
    const entry = {
      id: '..',
      originalDirs: ['/x'],
      createdAt: '2020-01-01T00:00:00Z',
      expiresAt: '2020-01-02T00:00:00Z',
      sizeBytes: 1,
      pinnedMemory: false,
    };
    await writeFile(file, JSON.stringify([entry]));
    await expect(purgeArchives(ctx, { onlyExpired: true })).rejects.toThrow(file);
    expect(await exists(file)).toBe(true);
  });

  it('stats are zero without archives', async () => {
    const { paths } = await setup();
    expect(await archiveStats(paths)).toEqual({ count: 0, bytes: 0 });
  });
});

describe('leftover archive folder', () => {
  it('a partial folder from an interrupted tar, with no index entry, does not block', async () => {
    const { ctx, paths } = await setup();
    const s = await session(paths.projectsDir, '-p');
    const partial = join(paths.dataDir, 'archives', 'w1');
    await mkdir(partial, { recursive: true });
    await writeFile(join(partial, '-p.tar.gz'), 'truncated');
    await archiveSessions(ctx, 'w1', [s], false);
    expect((await archiveStats(paths)).count).toBe(1);
    expect(await exists(s.dir)).toBe(false);
    expect(await restoreArchive(ctx, 'w1')).toEqual([s.dir]);
    expect(await readFile(join(s.dir, 'memory', 'm.md'), 'utf8')).toBe('mem');
  });
});
