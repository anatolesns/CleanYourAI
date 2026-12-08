import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Item } from '../../src/core/types.js';
import { addSkip, isSkipped, loadSkips } from '../../src/state/skips.js';
import { makeHome } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const item = (sizeBytes: number): Item => ({
  id: 'abc1234',
  kind: 'claude-aged',
  path: '/x',
  sizeBytes,
  partialSize: false,
  lastUsed: null,
  verdict: 'safe',
  evidence: [],
});

describe('skips', () => {
  it('returns an empty map when nothing was stored or the file is corrupt', async () => {
    const home = await makeHome();
    cleanups.push(home.cleanup);
    expect(await loadSkips(home.paths)).toEqual({});
    await addSkip(home.paths, item(1), new Date('2026-01-01'));
    await writeFile(join(home.paths.dataDir, 'skips.json'), '{nope');
    expect(await loadSkips(home.paths)).toEqual({});
  });

  it('stores a skip with time and size under the item id', async () => {
    const home = await makeHome();
    cleanups.push(home.cleanup);
    await addSkip(home.paths, item(100), new Date('2026-01-01T00:00:00Z'));
    expect(await loadSkips(home.paths)).toEqual({
      abc1234: { at: '2026-01-01T00:00:00.000Z', sizeBytes: 100 },
    });
    expect(await readFile(join(home.paths.dataDir, 'skips.json'), 'utf8')).toContain('abc1234');
  });

  it('isSkipped is true before skipDays and below 1.5x growth only', () => {
    const entry = { at: '2026-01-01T00:00:00.000Z', sizeBytes: 100 };
    const day = (n: number) => new Date(Date.parse(entry.at) + n * 24 * 3600 * 1000);
    expect(isSkipped(undefined, item(100), day(1), 30)).toBe(false);
    expect(isSkipped(entry, item(100), day(29), 30)).toBe(true);
    expect(isSkipped(entry, item(100), day(30), 30)).toBe(false);
    expect(isSkipped(entry, item(149), day(1), 30)).toBe(true);
    expect(isSkipped(entry, item(150), day(1), 30)).toBe(false);
  });

  it('a zero-size skip keeps hiding the item while it stays empty', () => {
    const entry = { at: '2026-01-01T00:00:00.000Z', sizeBytes: 0 };
    const now = new Date('2026-01-02T00:00:00.000Z');
    expect(isSkipped(entry, item(0), now, 30)).toBe(true);
    expect(isSkipped(entry, item(1), now, 30)).toBe(false);
  });
});
