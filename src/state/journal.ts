import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evidence, ItemKind, Paths, Verdict, WorktreeInfo } from '../core/types.js';

export interface JournalEntry {
  at: string;
  action: 'quarantine' | 'remove-worktree' | 'archive' | 'restore' | 'purge' | 'memory-merge';
  id: string;
  kind: ItemKind;
  path: string;
  sizeBytes: number;
  verdict: Verdict | null;
  evidence: Evidence[];
  worktree?: WorktreeInfo & {
    branchDeleted: boolean;
    rescueBranch: string | null;
    // Quarantine id of the hand-made files kept before removal; absent in older journals
    keptFiles?: string | null;
  };
  details?: Record<string, unknown>;
}

const file = (paths: Paths): string => join(paths.dataDir, 'journal.jsonl');

export async function appendJournal(paths: Paths, e: JournalEntry): Promise<void> {
  await mkdir(paths.dataDir, { recursive: true });
  await appendFile(file(paths), `${JSON.stringify(e)}\n`);
}

export async function readJournal(paths: Paths): Promise<JournalEntry[]> {
  let raw: string;
  try {
    raw = await readFile(file(paths), 'utf8');
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return [];
    throw err;
  }
  const entries: JournalEntry[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'id' in parsed &&
        typeof parsed.id === 'string'
      ) {
        entries.push(parsed);
      }
    } catch {
      // skip unparseable line
    }
  }
  return entries;
}

export async function latestFor(paths: Paths, id: string): Promise<JournalEntry | null> {
  const entries = await readJournal(paths);
  return entries.filter((e) => e.id === id).at(-1) ?? null;
}
