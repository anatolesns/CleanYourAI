import {
  chmod,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../../src/core/types.js';
import {
  listQuarantine,
  purgeQuarantine,
  quarantine,
  restoreQuarantined,
} from '../../src/state/quarantine.js';
import { makeHome } from '../helpers/fixtures.js';

vi.mock('node:fs/promises', async (orig) => {
  const actual = await orig<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const DAY = 24 * 3600 * 1000;
const t0 = new Date('2026-12-01T00:00:00Z');

const itemAt = (id: string, path: string, sizeBytes = 10): Item => ({
  id,
  kind: 'claude-aged',
  path,
  sizeBytes,
  partialSize: false,
  lastUsed: null,
  verdict: 'safe',
  evidence: [],
});

async function setup() {
  const h = await makeHome();
  cleanups.push(h.cleanup);
  const dir = join(h.paths.home, 'work', 'proj');
  await mkdir(join(dir, 'sub'), { recursive: true });
  await writeFile(join(dir, 'a.txt'), 'hello');
  await writeFile(join(dir, 'sub', 'b.txt'), 'world');
  await symlink('a.txt', join(dir, 'link'));
  return { ...h, dir };
}

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

describe('quarantine', () => {
  it('quarantine then restore puts the folder back identical', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir), t0, 7);
    expect(await exists(dir)).toBe(false);
    const q = join(paths.dataDir, 'quarantine', 'id1');
    expect(await readFile(join(q, 'payload', 'sub', 'b.txt'), 'utf8')).toBe('world');
    const manifest = JSON.parse(await readFile(join(q, 'manifest.json'), 'utf8'));
    expect(manifest).toEqual({
      id: 'id1',
      originalPath: dir,
      movedAt: t0.toISOString(),
      expiresAt: new Date(t0.getTime() + 7 * DAY).toISOString(),
      sizeBytes: 10,
    });
    expect(await restoreQuarantined(paths, 'id1')).toBe(dir);
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('hello');
    expect(await readFile(join(dir, 'sub', 'b.txt'), 'utf8')).toBe('world');
    expect(await exists(q)).toBe(false);
  });

  it('quarantines a single file and restores it, recreating missing parents', async () => {
    const { paths, dir } = await setup();
    const file = join(dir, 'a.txt');
    await quarantine(paths, itemAt('f1', file), t0, 7);
    await rm(dir, { recursive: true });
    await restoreQuarantined(paths, 'f1');
    expect(await readFile(file, 'utf8')).toBe('hello');
  });

  it('restore refuses to overwrite an existing path and changes nothing', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir), t0, 7);
    await mkdir(dir, { recursive: true });
    await expect(restoreQuarantined(paths, 'id1')).rejects.toThrow();
    expect(await exists(join(paths.dataDir, 'quarantine', 'id1', 'payload'))).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });

  it('ignores a manifest whose id could leave the quarantine, and never purges outside', async () => {
    const h = await setup();
    const evil = join(h.paths.dataDir, 'quarantine', 'evil');
    await mkdir(evil, { recursive: true });
    await writeFile(
      join(evil, 'manifest.json'),
      JSON.stringify({
        id: '..',
        originalPath: h.dir,
        movedAt: t0.toISOString(),
        expiresAt: t0.toISOString(),
        sizeBytes: 1,
      }),
    );
    expect(await listQuarantine(h.paths)).toEqual([]);
    await purgeQuarantine(h.paths, new Date(t0.getTime() + 30 * DAY), { onlyExpired: true });
    expect(await exists(join(evil, 'manifest.json'))).toBe(true);
    await expect(restoreQuarantined(h.paths, '../quarantine/evil')).rejects.toThrow('invalid id');
  });

  it('refuses to quarantine an id that is already quarantined', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir), t0, 7);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'new.txt'), 'x');
    await expect(quarantine(paths, itemAt('id1', dir), t0, 7)).rejects.toThrow();
    expect(await readFile(join(dir, 'new.txt'), 'utf8')).toBe('x');
    expect(
      await readFile(join(paths.dataDir, 'quarantine', 'id1', 'payload', 'a.txt'), 'utf8'),
    ).toBe('hello');
  });

  it('falls back to copy then remove on EXDEV, keeping symlinks', async () => {
    const { paths, dir } = await setup();
    const exdev = () => Promise.reject(Object.assign(new Error('x'), { code: 'EXDEV' }));
    await quarantine(paths, itemAt('id1', dir), t0, 7, exdev);
    expect(await exists(dir)).toBe(false);
    const payload = join(paths.dataDir, 'quarantine', 'id1', 'payload');
    expect(await readFile(join(payload, 'sub', 'b.txt'), 'utf8')).toBe('world');
    expect(await readlink(join(payload, 'link'))).toBe('a.txt');
  });

  it('propagates non-EXDEV rename errors and leaves the source untouched', async () => {
    const { paths, dir } = await setup();
    const eperm = () => Promise.reject(Object.assign(new Error('x'), { code: 'EPERM' }));
    await expect(quarantine(paths, itemAt('id1', dir), t0, 7, eperm)).rejects.toThrow('x');
    expect(await exists(join(dir, 'a.txt'))).toBe(true);
    expect(await exists(join(paths.dataDir, 'quarantine', 'id1'))).toBe(false);
  });

  it('lists entries and ignores folders without a valid manifest', async () => {
    const { paths, dir } = await setup();
    expect(await listQuarantine(paths)).toEqual([]);
    await quarantine(paths, itemAt('id1', dir, 42), t0, 7);
    await mkdir(join(paths.dataDir, 'quarantine', 'junk'), { recursive: true });
    expect(await listQuarantine(paths)).toEqual([
      {
        id: 'id1',
        originalPath: dir,
        expiresAt: new Date(t0.getTime() + 7 * DAY).toISOString(),
        sizeBytes: 42,
      },
    ]);
  });

  it('purge only removes expired entries by default', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('old', dir, 100), t0, 7);
    const other = join(paths.home, 'other');
    await mkdir(other);
    await quarantine(paths, itemAt('new', other, 5), new Date(t0.getTime() + 5 * DAY), 7);
    const freed = await purgeQuarantine(paths, new Date(t0.getTime() + 8 * DAY), {
      onlyExpired: true,
    });
    expect(freed).toBe(100);
    expect((await listQuarantine(paths)).map((e) => e.id)).toEqual(['new']);
  });

  it('purge with ids removes those even if not expired, ignoring unknown ids', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir, 100), t0, 7);
    const freed = await purgeQuarantine(paths, t0, { ids: ['id1', 'nope'], onlyExpired: false });
    expect(freed).toBe(100);
    expect(await listQuarantine(paths)).toEqual([]);
  });

  it('purge with ids and onlyExpired purges only the expired listed ids', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir, 100), t0, 7);
    const other = join(paths.home, 'other');
    await mkdir(other);
    await quarantine(paths, itemAt('id2', other, 5), t0, 30);
    const now = new Date(t0.getTime() + 8 * DAY);
    expect(await purgeQuarantine(paths, now, { ids: ['id2'], onlyExpired: true })).toBe(0);
    expect(await purgeQuarantine(paths, now, { ids: ['id1', 'id2'], onlyExpired: true })).toBe(100);
    expect((await listQuarantine(paths)).map((e) => e.id)).toEqual(['id2']);
  });

  it('purge everything when onlyExpired is false and no ids', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir, 100), t0, 7);
    expect(await purgeQuarantine(paths, t0, { onlyExpired: false })).toBe(100);
    expect(await listQuarantine(paths)).toEqual([]);
  });

  const exdev = () => Promise.reject(Object.assign(new Error('x'), { code: 'EXDEV' }));
  const asRoot = process.getuid?.() === 0;

  it.skipIf(asRoot)(
    'keeps payload and manifest when source removal fails after a copy',
    async () => {
      const { paths, dir } = await setup();
      const locked = join(dir, 'sub');
      await chmod(locked, 0o555);
      const q = join(paths.dataDir, 'quarantine', 'id1');
      try {
        await expect(quarantine(paths, itemAt('id1', dir), t0, 7, exdev)).rejects.toThrow();
        expect(await readFile(join(q, 'payload', 'sub', 'b.txt'), 'utf8')).toBe('world');
        expect(await exists(join(q, 'manifest.json'))).toBe(true);
      } finally {
        await chmod(locked, 0o755);
        await chmod(join(q, 'payload', 'sub'), 0o755);
      }
    },
  );

  it.skipIf(asRoot)('removes the partial copy and keeps the source when cp fails', async () => {
    const { paths, dir } = await setup();
    await chmod(join(dir, 'sub', 'b.txt'), 0o000);
    try {
      await expect(quarantine(paths, itemAt('id1', dir), t0, 7, exdev)).rejects.toThrow();
      expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('hello');
      expect(await exists(join(paths.dataDir, 'quarantine', 'id1'))).toBe(false);
    } finally {
      await chmod(join(dir, 'sub', 'b.txt'), 0o644);
    }
  });

  it('leaves the source untouched when the manifest cannot be written', async () => {
    const { paths, dir } = await setup();
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('disk full'));
    await expect(quarantine(paths, itemAt('id1', dir), t0, 7)).rejects.toThrow('disk full');
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('hello');
    expect(await exists(join(paths.dataDir, 'quarantine', 'id1'))).toBe(false);
  });

  it('handles a manifest without payload: listed, purgeable, restore reports it', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir, 7), t0, 7);
    await rm(join(paths.dataDir, 'quarantine', 'id1', 'payload'), { recursive: true });
    await rm(join(paths.home, 'work'), { recursive: true });
    expect(await listQuarantine(paths)).toHaveLength(1);
    await expect(restoreQuarantined(paths, 'id1')).rejects.toThrow('missing');
    expect(await exists(join(paths.home, 'work'))).toBe(false);
    expect(await purgeQuarantine(paths, t0, { onlyExpired: false })).toBe(7);
    expect(await listQuarantine(paths)).toEqual([]);
  });

  it('restores through copy and remove on EXDEV', async () => {
    const { paths, dir } = await setup();
    await quarantine(paths, itemAt('id1', dir), t0, 7);
    expect(await restoreQuarantined(paths, 'id1', exdev)).toBe(dir);
    expect(await readFile(join(dir, 'sub', 'b.txt'), 'utf8')).toBe('world');
    expect(await readlink(join(dir, 'link'))).toBe('a.txt');
    expect(await exists(join(paths.dataDir, 'quarantine', 'id1'))).toBe(false);
  });
});
