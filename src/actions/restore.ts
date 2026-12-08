import { stat } from 'node:fs/promises';
import { GIT_ENV } from '../core/exec.js';
import { itemId } from '../core/ids.js';
import type { Ctx, ItemKind } from '../core/types.js';
import { hasArchive, restoreArchive } from '../state/archive.js';
import { appendJournal, readJournal, type JournalEntry } from '../state/journal.js';
import { listQuarantine, restoreQuarantined } from '../state/quarantine.js';
import { git, gitOk } from './clean.js';

type WorktreeRestore = NonNullable<JournalEntry['worktree']>;

const KINDS: ItemKind[] = [
  'worktree',
  'session-dir',
  'claude-aged',
  'claude-tmp',
  'git-temp',
  'user-dir',
];

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

async function addWorktree(ctx: Ctx, path: string, info: WorktreeRestore): Promise<string> {
  const repo = info.repoPath;
  if (repo === null) throw new Error(`Cannot restore ${path}: its main repository is unknown`);
  if (await exists(path)) throw new Error(`Cannot restore: ${path} already exists`);
  const has = async (ref: string): Promise<boolean> =>
    (await git(ctx, repo, 'rev-parse', '--verify', '-q', ref)).code === 0;
  const short = info.head.slice(0, 7);
  for (const branch of [info.rescueBranch, info.branch]) {
    if (branch !== null && (await has(`refs/heads/${branch}`))) {
      await gitOk(ctx, repo, 'worktree', 'add', '--', path, branch);
      return `restored worktree ${path} on branch ${branch}`;
    }
  }
  if (!(await has(`${info.head}^{commit}`))) {
    const r = await ctx.run('git', ['-C', repo, 'fetch', '--quiet', 'origin', info.head], {
      env: GIT_ENV,
      timeoutMs: 30_000,
    });
    if (r.code !== 0 || !(await has(`${info.head}^{commit}`))) {
      throw new Error(`Cannot restore ${path}: commit ${short} is neither local nor on origin`);
    }
  }
  if (info.branch === null) {
    await gitOk(ctx, repo, 'worktree', 'add', '--detach', '--', path, info.head);
    return `restored worktree ${path} detached at ${short}`;
  }
  await gitOk(ctx, repo, 'worktree', 'add', '-b', info.branch, '--', path, info.head);
  return `restored worktree ${path} on new branch ${info.branch} at ${short}`;
}

export async function restore(ctx: Ctx, id: string): Promise<string> {
  const last = (await readJournal(ctx.paths)).filter((e) => e.id === id).at(-1) ?? null;
  const parts: string[] = [];
  let path = last?.path ?? null;
  let failure: unknown = null;
  try {
    if ((await listQuarantine(ctx.paths)).some((q) => q.id === id)) {
      path = await restoreQuarantined(ctx.paths, id);
      parts.push(`restored ${path} from quarantine`);
    } else if (last?.action === 'remove-worktree' && last.worktree !== undefined) {
      parts.push(await addWorktree(ctx, last.path, last.worktree));
    }
    if (await hasArchive(ctx.paths, id)) {
      const dirs = await restoreArchive(ctx, id);
      path ??= dirs[0] ?? null;
      parts.push(`restored ${dirs.join(', ')} from archive`);
    }
  } catch (err) {
    if (parts.length === 0) throw err;
    failure = err;
  }
  if (parts.length === 0 || path === null) throw new Error(`Nothing to restore for ${id}`);
  const restoredPath = path;
  await appendJournal(ctx.paths, {
    at: ctx.now().toISOString(),
    action: 'restore',
    id,
    kind: last?.kind ?? KINDS.find((k) => itemId(k, restoredPath) === id) ?? 'session-dir',
    path: restoredPath,
    sizeBytes: last?.sizeBytes ?? 0,
    verdict: null,
    evidence: [],
  });
  if (failure !== null) {
    const why = failure instanceof Error ? failure.message : String(failure);
    throw new Error(`Partly restored: ${parts.join('; ')}; then failed: ${why}`);
  }
  const text = parts.join('; ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
