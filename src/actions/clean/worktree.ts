import type { Ctx, Evidence, Item } from '../../core/types.js';
import type { SessionDir } from '../../detect/claude-projects.js';
import { git, gitOk } from '../../git/cmd.js';

export interface WorktreeFacts {
  // Main clone or main repo gone: the whole folder goes to quarantine
  folder: boolean;
  repo: string | null;
  onRemote: boolean;
  rescueBranch: string | null;
  createRescue: boolean;
  risk: string | null;
}

export const RESCUE_PREFIX = 'cya/rescue/';

export const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Failing or unknown evidence, except a PR state that is merely unknown (offline)
export const issues = (item: Item, ignore: string[] = []): Evidence[] =>
  item.evidence.filter(
    (e) =>
      e.status !== 'ok' &&
      !ignore.includes(e.check) &&
      !(e.check === 'review' && e.status === 'unknown'),
  );

export const problems = (item: Item, ignore: string[] = []): string =>
  issues(item, ignore)
    .map((e) => e.detail)
    .join('; ');

// Git could not inspect it: nothing can be decided, not even that its repo is gone
export const gitFailure = (item: Item): string | null =>
  item.evidence.find((e) => e.check === 'repo' && e.status === 'unknown')?.detail ?? null;

export const isMerged = (item: Item): boolean =>
  item.evidence.some(
    (e) => e.check === 'review' && e.status === 'ok' && e.detail.endsWith(' merged'),
  );

async function mainCloneRisk(ctx: Ctx, path: string): Promise<string | null> {
  try {
    const risks: string[] = [];
    const unpushed = ['rev-list', '-n1', '--all', '--not', '--remotes'];
    if ((await gitOk(ctx.run, path, ...unpushed)).trim())
      risks.push('local commits not on any remote');
    if ((await gitOk(ctx.run, path, 'stash', 'list')).trim()) risks.push('stash entries');
    const listed = await gitOk(ctx.run, path, 'worktree', 'list', '--porcelain');
    if (listed.split('\n').filter((l) => l.startsWith('worktree ')).length > 1)
      risks.push('linked worktrees');
    return risks.length === 0 ? null : `main clone has ${risks.join(', ')}`;
  } catch (err) {
    return `cannot inspect main clone: ${message(err)}`;
  }
}

export async function worktreeFacts(ctx: Ctx, item: Item): Promise<WorktreeFacts> {
  const wt = item.worktree;
  const repo = wt?.repoPath ?? null;
  const folder = repo === null || repo === item.path;
  const facts = { folder, repo, onRemote: false, rescueBranch: null, createRescue: false };
  if (wt === undefined || wt.head === '') return { ...facts, risk: null };
  const remotes = await git(ctx.run, item.path, 'branch', '-r', '--contains', wt.head);
  const onRemote = remotes.code === 0 && remotes.stdout.trim() !== '';
  const risk = repo === item.path ? await mainCloneRisk(ctx, item.path) : null;
  if (folder || wt.branch !== null || onRemote) return { ...facts, onRemote, risk };
  const rescue = `${RESCUE_PREFIX}${item.id}`;
  const refs = (
    await gitOk(
      ctx.run,
      item.path,
      'for-each-ref',
      '--contains',
      wt.head,
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    )
  )
    .split('\n')
    .filter((r) => r !== '');
  // A rescue branch left by an earlier attempt is reused and journaled
  const kept = refs.includes(`refs/heads/${rescue}`);
  return {
    ...facts,
    onRemote,
    risk,
    rescueBranch: refs.length === 0 || kept ? rescue : null,
    createRescue: refs.length === 0,
  };
}

export function sessionsOf(item: Item, all: SessionDir[]): SessionDir[] {
  const dirs = item.kind === 'session-dir' ? [item.path] : (item.sessionDirs ?? []);
  return all.filter((s) => dirs.includes(s.dir));
}

// The merge target is the main repo memory, unless that repo is the item itself or gone
export const mergeRepo = (facts: WorktreeFacts): string | null =>
  facts.folder ? null : facts.repo;
