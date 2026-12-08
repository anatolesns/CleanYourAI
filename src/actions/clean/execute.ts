import { basename } from 'node:path';
import { processInterrupt, type Interrupt } from '../../core/interrupt.js';
import type { Ctx, Evidence, Item } from '../../core/types.js';
import { readSessionDirs } from '../../detect/claude-projects.js';
import { git, gitOk } from '../../git/cmd.js';
import { scanOne } from '../../scan/index.js';
import { archiveSessions } from '../../state/archive.js';
import { appendJournal, type JournalEntry } from '../../state/journal.js';
import { quarantine } from '../../state/quarantine.js';
import { applyMemoryMerge, planMemoryMerge } from '../memory-merge.js';
import type { CleanPlan, CleanStep } from './plan.js';
import {
  gitFailure,
  isMerged,
  issues,
  mergeRepo,
  message,
  problems,
  sessionsOf,
  worktreeFacts,
} from './worktree.js';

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
  // An ignored age may fail or pass, never become unknown
  const keys = (i: Item): Set<string> =>
    new Set(
      issues(i, ignore)
        .map(issueKey)
        .filter((k) => !(step.ignoreAge && k === 'idle:fail')),
    );
  const before = keys(step.item);
  const after = keys(fresh);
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
