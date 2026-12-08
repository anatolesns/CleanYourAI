import { basename } from 'node:path';
import { GIT_ENV } from '../core/exec.js';
import type { Ctx, Item } from '../core/types.js';
import { readSessionDirs, type SessionDir } from '../detect/claude-projects.js';
import { scan, scanOne } from '../scan.js';
import { archiveSessions } from '../state/archive.js';
import { appendJournal, type JournalEntry } from '../state/journal.js';
import { quarantine } from '../state/quarantine.js';
import { applyMemoryMerge, planMemoryMerge, type MergePlan } from './memory-merge.js';

export interface CleanStep {
  item: Item;
  action: 'remove-worktree' | 'quarantine' | 'archive-sessions';
  deleteBranch: boolean;
  rescueBranch: string | null;
  memory: MergePlan | null;
  needsItemConfirm: boolean;
  restorable: boolean;
}

export interface CleanPlan {
  steps: CleanStep[];
  refused: { id: string; reason: string }[];
  totalBytes: number;
}

interface WorktreeFacts {
  // Main clone or main repo gone: the whole folder goes to quarantine
  folder: boolean;
  repo: string | null;
  onRemote: boolean;
  needsRescue: boolean;
  risk: string | null;
}

const RESCUE_PREFIX = 'cya/rescue/';

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const git = (ctx: Ctx, dir: string, ...args: string[]) =>
  ctx.run('git', ['-C', dir, ...args], { env: GIT_ENV });

export async function gitOk(ctx: Ctx, dir: string, ...args: string[]): Promise<string> {
  const r = await git(ctx, dir, ...args);
  if (r.code !== 0) {
    const why = r.timedOut ? 'timed out' : r.stderr.trim() || `exit ${String(r.code)}`;
    throw new Error(`git ${args.join(' ')} failed: ${why}`);
  }
  return r.stdout;
}

// Failing or unknown evidence, except a PR state that is merely unknown (offline)
const problems = (item: Item, ignore: string[] = []): string =>
  item.evidence
    .filter(
      (e) =>
        e.status !== 'ok' &&
        !ignore.includes(e.check) &&
        !(e.check === 'review' && e.status === 'unknown'),
    )
    .map((e) => e.detail)
    .join('; ');

const isMerged = (item: Item): boolean =>
  item.evidence.some(
    (e) => e.check === 'review' && e.status === 'ok' && e.detail.endsWith(' merged'),
  );

async function mainCloneRisk(ctx: Ctx, path: string): Promise<string | null> {
  try {
    const risks: string[] = [];
    if (
      (await gitOk(ctx, path, 'rev-list', '-n1', 'HEAD', '--branches', '--not', '--remotes')).trim()
    )
      risks.push('local commits not on any remote');
    if ((await gitOk(ctx, path, 'stash', 'list')).trim()) risks.push('stash entries');
    const listed = await gitOk(ctx, path, 'worktree', 'list', '--porcelain');
    if (listed.split('\n').filter((l) => l.startsWith('worktree ')).length > 1)
      risks.push('linked worktrees');
    return risks.length === 0 ? null : `main clone has ${risks.join(', ')}`;
  } catch (err) {
    return `cannot inspect main clone: ${message(err)}`;
  }
}

async function worktreeFacts(ctx: Ctx, item: Item): Promise<WorktreeFacts> {
  const wt = item.worktree;
  const repo = wt?.repoPath ?? null;
  const folder = repo === null || repo === item.path;
  if (wt === undefined || wt.head === '') {
    return { folder, repo, onRemote: false, needsRescue: false, risk: null };
  }
  const remotes = await git(ctx, item.path, 'branch', '-r', '--contains', wt.head);
  const onRemote = remotes.code === 0 && remotes.stdout.trim() !== '';
  let needsRescue = false;
  if (!folder && wt.branch === null && !onRemote) {
    const refs = await gitOk(
      ctx,
      item.path,
      'for-each-ref',
      '--contains',
      wt.head,
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    );
    needsRescue = refs.trim() === '';
  }
  const risk = repo === item.path ? await mainCloneRisk(ctx, item.path) : null;
  return { folder, repo, onRemote, needsRescue, risk };
}

function sessionsOf(item: Item, all: SessionDir[]): SessionDir[] {
  const dirs = item.kind === 'session-dir' ? [item.path] : (item.sessionDirs ?? []);
  return all.filter((s) => dirs.includes(s.dir));
}

// The merge target is the main repo memory, unless that repo is the item itself or gone
const mergeRepo = (facts: WorktreeFacts): string | null => (facts.folder ? null : facts.repo);

async function previewMemory(ctx: Ctx, item: Item, sessions: SessionDir[], repo: string | null) {
  const withMemory = sessions.filter((s) => s.memoryFiles.length > 0);
  if (withMemory.length === 0) return null;
  const plans = await Promise.all(
    withMemory.map((s) => planMemoryMerge(s, repo, basename(item.path), ctx.paths)),
  );
  return {
    target: plans[0]?.target ?? null,
    copies: plans.flatMap((p) => p.copies),
    indexLines: plans.flatMap((p) => p.indexLines),
  };
}

async function planStep(ctx: Ctx, item: Item, all: SessionDir[]): Promise<CleanStep | string> {
  if (item.verdict === 'keep') return `keep: ${problems(item)}`;
  const base = { item, deleteBranch: false, rescueBranch: null, memory: null, restorable: true };
  const confirm = item.verdict === 'check';
  if (item.kind === 'session-dir') {
    const memory = await previewMemory(ctx, item, sessionsOf(item, all), null);
    return { ...base, action: 'archive-sessions', memory, needsItemConfirm: confirm };
  }
  if (item.kind !== 'worktree') return { ...base, action: 'quarantine', needsItemConfirm: confirm };
  const facts = await worktreeFacts(ctx, item);
  if (facts.risk !== null) return facts.risk;
  const branch = item.worktree?.branch ?? null;
  const restorable = !facts.folder || facts.onRemote;
  return {
    ...base,
    action: 'remove-worktree',
    deleteBranch:
      !facts.folder &&
      branch !== null &&
      !branch.startsWith(RESCUE_PREFIX) &&
      (facts.onRemote || isMerged(item)),
    rescueBranch: facts.needsRescue ? `${RESCUE_PREFIX}${item.id}` : null,
    memory: await previewMemory(ctx, item, sessionsOf(item, all), mergeRepo(facts)),
    needsItemConfirm: confirm || !restorable,
    restorable,
  };
}

export async function planClean(
  ctx: Ctx,
  ids: string[] | 'all-safe',
  opts: { offline: boolean },
): Promise<CleanPlan> {
  const { items } = await scan(ctx, { offline: opts.offline, includeSkipped: ids !== 'all-safe' });
  const sessions = await readSessionDirs(ctx.paths);
  const chosen =
    ids === 'all-safe'
      ? items.filter((i) => i.verdict === 'safe')
      : ids.map((id) => items.find((i) => i.id === id) ?? id);
  const plan: CleanPlan = { steps: [], refused: [], totalBytes: 0 };
  for (const item of chosen) {
    if (typeof item === 'string') {
      plan.refused.push({ id: item, reason: 'not found' });
      continue;
    }
    const step = await planStep(ctx, item, sessions).catch(
      (err: unknown) => `cannot plan: ${message(err)}`,
    );
    if (typeof step === 'string') plan.refused.push({ id: item.id, reason: step });
    else {
      plan.steps.push(step);
      plan.totalBytes += item.sizeBytes;
    }
  }
  return plan;
}

function recheck(step: CleanStep, fresh: Item | null): string | null {
  if (fresh === null) return 'no longer exists';
  if (fresh.verdict === 'keep') return `now keep: ${problems(fresh)}`;
  const planned = step.item.worktree;
  if (
    planned !== undefined &&
    (fresh.worktree?.head !== planned.head || fresh.worktree?.branch !== planned.branch)
  )
    return 'HEAD or branch changed since the preview';
  if (step.item.verdict !== 'safe' || fresh.verdict === 'safe') return null;
  // An offline re-check cannot see the merged PR that made the item safe at plan time
  if (isMerged(step.item) && problems(fresh, ['pushed']) === '') return null;
  return `no longer safe: ${problems(fresh)}`;
}

const entry = (
  ctx: Ctx,
  item: Item,
  action: JournalEntry['action'],
  extra: Partial<JournalEntry> = {},
): JournalEntry => ({
  at: ctx.now().toISOString(),
  action,
  id: item.id,
  kind: item.kind,
  path: item.path,
  sizeBytes: item.sizeBytes,
  verdict: item.verdict,
  evidence: item.evidence,
  ...extra,
});

async function mergeAndArchive(ctx: Ctx, item: Item, repo: string | null): Promise<void> {
  const sessions = sessionsOf(item, await readSessionDirs(ctx.paths));
  if (sessions.length === 0) {
    if (item.kind === 'session-dir') throw new Error('session folder not found');
    return;
  }
  let pinned = false;
  for (const s of sessions.filter((d) => d.memoryFiles.length > 0)) {
    const plan = await planMemoryMerge(s, repo, basename(item.path), ctx.paths);
    if (plan.target === null) {
      pinned = true;
      continue;
    }
    await applyMemoryMerge(plan);
    await appendJournal(
      ctx.paths,
      entry(ctx, item, 'memory-merge', {
        details: { from: s.dir, target: plan.target, files: plan.copies.map((c) => c.to) },
      }),
    );
  }
  await archiveSessions(ctx, item.id, sessions, pinned);
}

async function removeWorktree(ctx: Ctx, step: CleanStep, item: Item): Promise<void> {
  const wt = item.worktree ?? { repoPath: null, remoteUrl: null, branch: null, head: '' };
  const facts = await worktreeFacts(ctx, item);
  if (facts.risk !== null) throw new Error(facts.risk);
  const repo = facts.folder ? null : facts.repo;
  let rescueBranch: string | null = null;
  if (repo !== null && facts.needsRescue) {
    rescueBranch = `${RESCUE_PREFIX}${item.id}`;
    await gitOk(ctx, repo, 'branch', '--', rescueBranch, wt.head);
  }
  await mergeAndArchive(ctx, item, mergeRepo(facts));
  // Never `git worktree remove` a main clone; a quarantined folder stays restorable
  if (repo === null) await quarantine(ctx.paths, item, ctx.now(), ctx.settings.quarantineDays);
  else await gitOk(ctx, repo, 'worktree', 'remove', '--force', '--', item.path);
  let branchDeleted = false;
  if (
    repo !== null &&
    wt.branch !== null &&
    step.deleteBranch &&
    (facts.onRemote || isMerged(step.item))
  ) {
    branchDeleted = (await git(ctx, repo, 'branch', '-D', '--', wt.branch)).code === 0;
  }
  const restoreInfo = { ...wt, branchDeleted, rescueBranch };
  await appendJournal(
    ctx.paths,
    entry(ctx, item, 'remove-worktree', {
      worktree: restoreInfo,
      ...(repo === null && { details: { quarantined: true } }),
    }),
  ).catch((err: unknown) => {
    throw new Error(
      `removed, but the journal could not be written (${message(err)}); restore info: ${JSON.stringify(restoreInfo)}`,
    );
  });
}

async function execute(ctx: Ctx, step: CleanStep, item: Item): Promise<void> {
  if (step.action === 'remove-worktree') return removeWorktree(ctx, step, item);
  if (step.action === 'archive-sessions') {
    await mergeAndArchive(ctx, item, null);
    await appendJournal(ctx.paths, entry(ctx, item, 'archive'));
    return;
  }
  await quarantine(ctx.paths, item, ctx.now(), ctx.settings.quarantineDays);
  await appendJournal(ctx.paths, entry(ctx, item, 'quarantine'));
}

export async function executeClean(
  ctx: Ctx,
  plan: CleanPlan,
  confirmItem: (s: CleanStep) => Promise<boolean>,
): Promise<{ done: string[]; aborted: { id: string; reason: string }[]; freedBytes: number }> {
  const done: string[] = [];
  const aborted: { id: string; reason: string }[] = [];
  let freedBytes = 0;
  for (const step of plan.steps) {
    const id = step.item.id;
    try {
      if (step.needsItemConfirm && !(await confirmItem(step))) {
        aborted.push({ id, reason: 'not confirmed' });
        continue;
      }
      const fresh = await scanOne(ctx, id, { offline: true });
      const reason = recheck(step, fresh);
      if (reason !== null || fresh === null) {
        aborted.push({ id, reason: reason ?? 'no longer exists' });
        continue;
      }
      await execute(ctx, step, fresh);
      done.push(id);
      freedBytes += fresh.sizeBytes;
    } catch (err) {
      aborted.push({ id, reason: message(err) });
    }
  }
  return { done, aborted, freedBytes };
}
