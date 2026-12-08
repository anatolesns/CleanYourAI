import { basename } from 'node:path';
import { processInterrupt, type Interrupt } from '../core/interrupt.js';
import type { Ctx, Evidence, Item } from '../core/types.js';
import { readSessionDirs, type SessionDir } from '../detect/claude-projects.js';
import { git, gitOk } from '../git/cmd.js';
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
  // What `restore` will not bring back, when the rest of the item can come back
  notRestored: string | null;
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
  rescueBranch: string | null;
  createRescue: boolean;
  risk: string | null;
}

const RESCUE_PREFIX = 'cya/rescue/';

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Failing or unknown evidence, except a PR state that is merely unknown (offline)
const issues = (item: Item, ignore: string[] = []): Evidence[] =>
  item.evidence.filter(
    (e) =>
      e.status !== 'ok' &&
      !ignore.includes(e.check) &&
      !(e.check === 'review' && e.status === 'unknown'),
  );

const problems = (item: Item, ignore: string[] = []): string =>
  issues(item, ignore)
    .map((e) => e.detail)
    .join('; ');

// Git could not inspect it: nothing can be decided, not even that its repo is gone
const gitFailure = (item: Item): string | null =>
  item.evidence.find((e) => e.check === 'repo' && e.status === 'unknown')?.detail ?? null;

const isMerged = (item: Item): boolean =>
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

async function worktreeFacts(ctx: Ctx, item: Item): Promise<WorktreeFacts> {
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
  const base = {
    item,
    deleteBranch: false,
    rescueBranch: null,
    memory: null,
    restorable: true,
    notRestored: null,
  };
  const confirm = item.verdict === 'check';
  if (item.kind === 'session-dir') {
    const memory = await previewMemory(ctx, item, sessionsOf(item, all), null);
    return { ...base, action: 'archive-sessions', memory, needsItemConfirm: confirm };
  }
  if (item.kind !== 'worktree') return { ...base, action: 'quarantine', needsItemConfirm: confirm };
  const failure = gitFailure(item);
  if (failure !== null) return failure;
  const facts = await worktreeFacts(ctx, item);
  if (facts.risk !== null) return facts.risk;
  const branch = item.worktree?.branch ?? null;
  // `worktree remove --force` deletes hand-made ignored files for good; a quarantined folder
  // comes back whole
  const handmade = facts.folder
    ? undefined
    : item.evidence.find((e) => e.check === 'handmade-ignored' && e.status !== 'ok');
  const restorable = handmade === undefined;
  return {
    ...base,
    action: facts.folder ? 'quarantine' : 'remove-worktree',
    notRestored: handmade?.detail.replace(/^ignored files: /, '') ?? null,
    deleteBranch:
      !facts.folder && branch !== null && !branch.startsWith(RESCUE_PREFIX) && facts.onRemote,
    rescueBranch: facts.rescueBranch,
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

// The idle age is not compared: it only moves with the clock
const issueKey = (e: Evidence): string =>
  e.check === 'idle' ? `${e.check}:${e.status}` : `${e.check}:${e.status}:${e.detail}`;

function recheck(step: CleanStep, fresh: Item | null): string | null {
  if (fresh === null) return 'no longer exists';
  if (fresh.verdict === 'keep') return `now keep: ${problems(fresh)}`;
  const planned = step.item.worktree;
  if (
    planned !== undefined &&
    (fresh.worktree?.head !== planned.head || fresh.worktree?.branch !== planned.branch)
  )
    return 'HEAD or branch changed since the preview';
  // An offline re-check cannot see the merged PR the plan relied on
  const ignore = isMerged(step.item) ? ['pushed'] : [];
  const before = new Set(issues(step.item, ignore).map(issueKey));
  const after = new Set(issues(fresh, ignore).map(issueKey));
  if (before.size === after.size && [...after].every((k) => before.has(k))) return null;
  return step.item.verdict === 'safe'
    ? `no longer safe: ${problems(fresh)}`
    : `changed since the preview: ${problems(fresh) || 'checks now pass'}`;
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

// Returns a warning when the worktree is gone but the journal could not be written
async function removeWorktree(ctx: Ctx, step: CleanStep, item: Item): Promise<string | null> {
  const wt = item.worktree ?? { repoPath: null, remoteUrl: null, branch: null, head: '' };
  const failure = gitFailure(item);
  if (failure !== null) throw new Error(failure);
  const facts = await worktreeFacts(ctx, item);
  if (facts.risk !== null) throw new Error(facts.risk);
  const repo = facts.folder ? null : facts.repo;
  if (repo !== null && facts.createRescue && facts.rescueBranch !== null) {
    await gitOk(ctx.run, repo, 'branch', '--', facts.rescueBranch, wt.head);
  }
  await mergeAndArchive(ctx, item, mergeRepo(facts));
  // Never `git worktree remove` a main clone; a quarantined folder stays restorable
  if (repo === null) await quarantine(ctx.paths, item, ctx.now(), ctx.settings.quarantineDays);
  else await gitOk(ctx.run, repo, 'worktree', 'remove', '--force', '--', item.path);
  let branchDeleted = false;
  // Only a branch whose tip is on a remote: a merged PR alone may miss later commits
  if (repo !== null && wt.branch !== null && step.deleteBranch && facts.onRemote) {
    // Fails safely when the tip is no longer the checked HEAD
    const ref = `refs/heads/${wt.branch}`;
    branchDeleted = (await git(ctx.run, repo, 'update-ref', '-d', ref, wt.head)).code === 0;
  }
  const restoreInfo = { ...wt, branchDeleted, rescueBranch: facts.rescueBranch };
  try {
    await appendJournal(
      ctx.paths,
      entry(ctx, item, 'remove-worktree', {
        worktree: restoreInfo,
        ...(repo === null && { details: { quarantined: true } }),
      }),
    );
    return null;
  } catch (err) {
    return `removed, but the journal could not be written (${message(err)}); restore info: ${JSON.stringify(restoreInfo)}`;
  }
}

async function execute(ctx: Ctx, step: CleanStep, item: Item): Promise<string | null> {
  // A worktree folder labelled `quarantine` still needs its sessions, memory and journal
  if (item.kind === 'worktree') return removeWorktree(ctx, step, item);
  const archive = step.action === 'archive-sessions';
  if (archive) await mergeAndArchive(ctx, item, null);
  else await quarantine(ctx.paths, item, ctx.now(), ctx.settings.quarantineDays);
  try {
    await appendJournal(ctx.paths, entry(ctx, item, archive ? 'archive' : 'quarantine'));
    return null;
  } catch (err) {
    return `${archive ? 'archived' : 'quarantined'}, but the journal could not be written (${message(err)})`;
  }
}

export async function executeClean(
  ctx: Ctx,
  plan: CleanPlan,
  confirmItem: (s: CleanStep) => Promise<boolean>,
  interrupt: Interrupt = processInterrupt,
): Promise<{
  done: string[];
  aborted: { id: string; reason: string }[];
  warnings: { id: string; reason: string }[];
  freedBytes: number;
  quarantinedBytes: number;
}> {
  const done: string[] = [];
  const aborted: { id: string; reason: string }[] = [];
  const warnings: { id: string; reason: string }[] = [];
  let freedBytes = 0;
  let quarantinedBytes = 0;
  for (const step of plan.steps) {
    const id = step.item.id;
    if (interrupt.requested()) {
      aborted.push({ id, reason: 'interrupted' });
      continue;
    }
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
      const warning = await interrupt.critical(
        () => execute(ctx, step, fresh),
        `${id} (${fresh.path})`,
      );
      if (warning !== null) warnings.push({ id, reason: warning });
      done.push(id);
      if (step.action === 'quarantine') quarantinedBytes += fresh.sizeBytes;
      else freedBytes += fresh.sizeBytes;
    } catch (err) {
      aborted.push({ id, reason: message(err) });
    }
  }
  return { done, aborted, warnings, freedBytes, quarantinedBytes };
}
