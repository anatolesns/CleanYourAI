import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diskUsage } from '../../src/core/size.js';
import { makeHome } from '../helpers/fixtures.js';

describe('diskUsage', () => {
  let home: Awaited<ReturnType<typeof makeHome>>;
  let dir: string;
  beforeEach(async () => {
    home = await makeHome();
    dir = join(home.paths.home, 'd');
    await mkdir(dir);
  });
  afterEach(async () => {
    await home.cleanup();
  });

  it('sums allocated size and ignores symlink loops', async () => {
    await writeFile(join(dir, 'big'), Buffer.alloc(100 * 1024, 1));
    await symlink(dir, join(dir, 'loop'));
    const r = await diskUsage(dir);
    expect(r.bytes).toBeGreaterThanOrEqual(100 * 1024);
    expect(r.partial).toBe(false);
  });

  it('counts nested files', async () => {
    await mkdir(join(dir, 'a', 'b'), { recursive: true });
    await writeFile(join(dir, 'a', 'b', 'f'), Buffer.alloc(50 * 1024, 1));
    expect((await diskUsage(dir)).bytes).toBeGreaterThanOrEqual(50 * 1024);
  });

  it('returns zero and partial for a missing path', async () => {
    expect(await diskUsage(join(dir, 'nope'))).toEqual({ bytes: 0, partial: true });
  });

  it.skipIf(process.getuid?.() === 0)('marks size partial on unreadable subdirectory', async () => {
    const locked = join(dir, 'locked');
    await mkdir(locked);
    await writeFile(join(dir, 'ok'), 'x');
    await chmod(locked, 0o000);
    try {
      expect((await diskUsage(dir)).partial).toBe(true);
    } finally {
      await chmod(locked, 0o755);
    }
  });
});
