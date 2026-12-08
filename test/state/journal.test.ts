import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendJournal,
  latestFor,
  readJournal,
  type JournalEntry,
} from '../../src/state/journal.js';
import { makeHome } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const entry = (id: string, action: JournalEntry['action'], at: string): JournalEntry => ({
  at,
  action,
  id,
  kind: 'claude-aged',
  path: '/x',
  sizeBytes: 1,
  verdict: 'safe',
  evidence: [],
});

describe('journal', () => {
  it('is append-only JSON Lines and creates the data dir', async () => {
    const h = await makeHome();
    cleanups.push(h.cleanup);
    await appendJournal(h.paths, entry('a', 'quarantine', '2026-01-01T00:00:00Z'));
    await appendJournal(h.paths, entry('b', 'purge', '2026-01-02T00:00:00Z'));
    const raw = await readFile(join(h.paths.dataDir, 'journal.jsonl'), 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trim().split('\n')).toHaveLength(2);
    expect((await readJournal(h.paths)).map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('returns an empty list when there is no journal and skips bad lines', async () => {
    const h = await makeHome();
    cleanups.push(h.cleanup);
    expect(await readJournal(h.paths)).toEqual([]);
    await appendJournal(h.paths, entry('a', 'quarantine', '2026-01-01T00:00:00Z'));
    const file = join(h.paths.dataDir, 'journal.jsonl');
    const good = await readFile(file, 'utf8');
    await writeFile(file, `not json\n[1]\n{"x":1}\n${good}{"half":\n`);
    expect((await readJournal(h.paths)).map((e) => e.id)).toEqual(['a']);
  });

  it('rethrows read errors other than a missing file', async () => {
    const h = await makeHome();
    cleanups.push(h.cleanup);
    await mkdir(join(h.paths.dataDir, 'journal.jsonl'), { recursive: true });
    await expect(readJournal(h.paths)).rejects.toThrow();
  });

  it('latestFor returns the last entry for an id, or null', async () => {
    const h = await makeHome();
    cleanups.push(h.cleanup);
    await appendJournal(h.paths, entry('a', 'quarantine', '2026-01-01T00:00:00Z'));
    await appendJournal(h.paths, entry('b', 'quarantine', '2026-01-02T00:00:00Z'));
    await appendJournal(h.paths, entry('a', 'restore', '2026-01-03T00:00:00Z'));
    expect((await latestFor(h.paths, 'a'))?.action).toBe('restore');
    expect(await latestFor(h.paths, 'zzz')).toBeNull();
  });
});
