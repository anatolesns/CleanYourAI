import { GIT_ENV } from '../core/exec.js';
import { exists } from '../core/fs.js';
import { itemId } from '../core/ids.js';
import type { Ctx, ItemKind } from '../core/types.js';
import { hasArchive, restoreArchive } from '../state/archive.js';
import { appendJournal, readJournal, type JournalEntry } from '../state/journal.js';
import { listQuarantine, restoreQuarantined } from '../state/quarantine.js';
import { git, gitOk } from '../git/cmd.js';
import { restoreKeptFiles } from './keep-files.js';

type WorktreeRestore = NonNullable<JournalEntry['worktree']>;

const KINDS: ItemKind[] = [
  'worktree',
  'session-dir',
  'claude-aged',
  'claude-tmp',
  'git-temp',
  'user-dir',
];

async function addWorktree(ctx: Ctx, path: string, info: WorktreeRestore): Promise<string> {
  const repo = info.repoPath;
  if (repo === null) throw new Error(`Cannot restore ${path}: its main repository is unknown`);
  if (await exists(path)) throw new Error(`Cannot restore: ${path} already exists`);
  const has = async (ref: string): Promise<boolean> =>
    (await git(ctx.run, repo, 'rev-parse', '--verify', '-q', ref)).code === 0;
  const short = info.head.slice(0, 7);
  for (const branch of [info.rescueBranch, info.branch]) {
    if (branch !== null && (await has(`refs/heads/${branch}`))) {
      await gitOk(ctx.run, repo, 'worktree', 'add', '--', path, branch);
      return `restored worktree ${path} on branch ${branch}`;
    }
  }
  // The journal is a plain file: never hand git an option disguised as a commit
  if (!/^[0-9a-f]{40,64}$/.test(info.head)) {
    throw new Error(`Cannot restore ${path}: invalid commit id in the journal`);
  }
  if (!(await has(`${info.head}^{commit}`))) {
    const r = await ctx.run('git', ['-C', repo, 'fetch', '--quiet', '--', 'origin', info.head], {
      env: GIT_ENV,
      timeoutMs: 30_000,
    });
    if (r.code !== 0 || !(await has(`${info.head}^{commit}`))) {
      throw new Error(`Cannot restore ${path}: commit ${short} is neither local nor on origin`);
    }
  }
  if (info.branch === null) {
    await gitOk(ctx.run, repo, 'worktree', 'add', '--detach', '--', path, info.head);
    return `restored worktree ${path} detached at ${short}`;
  }
  await gitOk(ctx.run, repo, 'worktree', 'add', '-b', info.branch, '--', path, info.head);
  return `restored worktree ${path} on new branch ${info.branch} at ${short}`;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function restore(ctx: Ctx, id: string): Promise<string> {
  const mine = (await readJournal(ctx.paths)).filter((e) => e.id === id);
  // A partial restore leaves the rest to retry: look past it
  while (mine.at(-1)?.details?.notRestored !== undefined) mine.pop();
  const last = mine.at(-1) ?? null;
  const restored: string[] = [];
  const failed: string[] = [];
  let path = last?.path ?? null;
  // Each part is restored on its own: a failed worktree must not hold back its sessions
  const attempt = async (part: () => Promise<string | null>): Promise<void> => {
    try {
      const done = await part();
      if (done !== null) restored.push(done);
    } catch (err) {
      failed.push(message(err));
    }
  };
  await attempt(async () => {
    if ((await listQuarantine(ctx.paths)).some((q) => q.id === id)) {
      path = await restoreQuarantined(ctx.paths, id);
      return `restored ${path} from quarantine`;
    }
    if (last?.action === 'remove-worktree' && last.worktree !== undefined) {
      return addWorktree(ctx, last.path, last.worktree);
    }
    return null;
  });
  await attempt(async () => {
    const kept = last?.action === 'remove-worktree' ? (last.worktree?.keptFiles ?? null) : null;
    if (last === null || kept === null) return null;
    if (!(await listQuarantine(ctx.paths)).some((q) => q.id === kept)) return null;
    if (!(await exists(last.path))) {
      throw new Error(`kept files stay in quarantine as ${kept}: ${last.path} is missing`);
    }
    const { restored: back, skipped } = await restoreKeptFiles(ctx, kept, last.path);
    const parts = [];
    if (back.length > 0) parts.push(`restored kept files ${back.join(', ')}`);
    if (skipped.length > 0) parts.push(`not overwritten: ${skipped.join(', ')}`);
    return parts.length > 0 ? parts.join('; ') : null;
  });
  await attempt(async () => {
    if (!(await hasArchive(ctx.paths, id))) return null;
    const dirs = await restoreArchive(ctx, id);
    path ??= dirs[0] ?? null;
    return `restored ${dirs.join(', ')} from archive`;
  });
  if (restored.length === 0 || path === null) {
    throw new Error(failed.length > 0 ? failed.join('; ') : `Nothing to restore for ${id}`);
  }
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
    ...(failed.length > 0 && { details: { notRestored: failed } }),
  });
  const text = [...restored, ...failed.map((f) => `not restored: ${f}`)].join('; ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
