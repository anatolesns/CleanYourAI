import { basename } from 'node:path';
import type { Ctx, Item } from '../../core/types.js';
import { readSessionDirs, type SessionDir } from '../../detect/claude-projects.js';
import { scan } from '../../scan/index.js';
import {
  alreadyKept,
  keptBytes,
  keptEntries,
  keptFilesId,
  keptInQuarantine,
} from '../keep-files.js';
import { planMemoryMerge, type MergePlan } from '../memory-merge.js';
import {
  RESCUE_PREFIX,
  gitFailure,
  mergeRepo,
  message,
  problems,
  sessionsOf,
  worktreeFacts,
} from './worktree.js';

export interface CleanStep {
  item: Item;
  action: 'remove-worktree' | 'quarantine' | 'archive-sessions';
  deleteBranch: boolean;
  rescueBranch: string | null;
  memory: MergePlan | null;
  needsItemConfirm: boolean;
  // The re-check tolerates a failing idle check: the user chose to clean it anyway
  ignoreAge: boolean;
  // Hand-made ignored files copied to quarantine before the worktree goes
  keepFiles: boolean;
  keptBytes: number;
  restorable: boolean;
  // What `restore` will not bring back, when the rest of the item can come back
  notRestored: string | null;
}

export type CleanOptions = Record<string, { ignoreAge?: boolean; keepFiles?: boolean }>;

export interface CleanPlan {
  steps: CleanStep[];
  refused: { id: string; reason: string }[];
  totalBytes: number;
}

// What a step frees and what it moves to quarantine, for an item of this size
export function stepBytes(
  step: CleanStep,
  sizeBytes: number,
): { freed: number; quarantined: number } {
  if (step.action === 'quarantine') return { freed: 0, quarantined: sizeBytes };
  return { freed: Math.max(0, sizeBytes - step.keptBytes), quarantined: step.keptBytes };
}

export function planTotals(plan: CleanPlan): { freed: number; quarantined: number } {
  const all = plan.steps.map((s) => stepBytes(s, s.item.sizeBytes));
  return {
    freed: all.reduce((n, b) => n + b.freed, 0),
    quarantined: all.reduce((n, b) => n + b.quarantined, 0),
  };
}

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

async function planStep(
  ctx: Ctx,
  item: Item,
  all: SessionDir[],
  option: CleanOptions[string] = {},
): Promise<CleanStep | string> {
  if (item.verdict === 'keep') return `keep: ${problems(item)}`;
  const idle = item.evidence.find((e) => e.check === 'idle')?.status;
  if (option.ignoreAge === true && idle === 'unknown')
    return 'last use unknown; age cannot be ignored';
  const base = {
    item,
    ignoreAge: option.ignoreAge === true && idle === 'fail',
    keepFiles: false,
    keptBytes: 0,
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
  const kept = option.keepFiles === true && handmade !== undefined ? keptEntries(item) : [];
  if (kept.length > 0 && (await keptInQuarantine(ctx, item.id)))
    return alreadyKept(keptFilesId(item.id));
  const restorable = handmade === undefined || kept.length > 0;
  return {
    ...base,
    action: facts.folder ? 'quarantine' : 'remove-worktree',
    keepFiles: kept.length > 0,
    keptBytes: kept.length > 0 ? await keptBytes(item.path, kept) : 0,
    notRestored: restorable ? null : (handmade?.detail.replace(/^ignored files: /, '') ?? null),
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
  opts: { offline: boolean; options?: CleanOptions },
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
    const step = await planStep(ctx, item, sessions, opts.options?.[item.id]).catch(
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
