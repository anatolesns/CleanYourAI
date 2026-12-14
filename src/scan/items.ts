import { realpath } from 'node:fs/promises';
import { sep } from 'node:path';
import type { Ctx, Evidence, Item, ItemKind, Verdict, WorktreeInfo } from '../core/types.js';
import type { SessionDir } from '../detect/claude-projects.js';
import { forgeStatus, type ForgeStatus } from '../git/forge.js';
import { inspectWorktree } from '../git/inspect.js';
import { agedVerdict, GIT_TEMP_HOURS, inUseEvidence } from '../verdict/aged.js';
import { worktreeVerdict } from '../verdict/worktree.js';

export type Plan = {
  id: string;
  realPath: string;
  kind: ItemKind;
  path: string;
  lastUsed: Date | null;
  mainClone?: boolean;
  session?: SessionDir;
  // session-dir and claude-tmp: the project folder they belong to
  cwd?: string;
  cwdError?: string;
  gitTrees?: string[];
  insideGitTree?: string;
  locked?: string;
};

const UNKNOWN_FORGE: ForgeStatus = { forge: null, state: 'unknown', ref: null, url: null };

export const inside = (path: string, dir: string): boolean => path.startsWith(dir + sep);

export const real = (p: string): Promise<string> => realpath(p).catch(() => p);

export function newest(...dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((a, d) => (d !== null && (a === null || d > a) ? d : a), null);
}

export async function worktreeItem(
  ctx: Ctx,
  p: Plan,
  sessions: SessionDir[],
  offline: boolean,
  inUse: boolean,
  inUseBy?: string,
): Promise<Pick<Item, 'verdict' | 'evidence' | 'lastUsed' | 'worktree' | 'sessionDirs'>> {
  const path = await real(p.path);
  const mine: SessionDir[] = [];
  for (const s of sessions) if (s.cwd !== null && (await real(s.cwd)) === path) mine.push(s);
  const inspection = await inspectWorktree(ctx.run, p.path, ctx.settings.rebuildable);
  const git = inspection.status === 'ok' ? inspection.git : null;
  const lastUsed = newest(git?.trackedLastModified ?? null, ...mine.map((s) => s.lastActivity));
  const forge =
    git === null || offline ? UNKNOWN_FORGE : await forgeStatus(ctx.run, git.remoteUrl, git.branch);
  const worktree: WorktreeInfo =
    git === null
      ? { repoPath: null, remoteUrl: null, branch: null, head: '' }
      : {
          repoPath: p.mainClone ? p.path : git.mainRepoPath,
          remoteUrl: git.remoteUrl,
          branch: git.branch,
          head: git.head,
        };
  const { verdict, evidence } = worktreeVerdict(
    {
      inspection,
      forge,
      inUse,
      ...(inUseBy !== undefined && { inUseBy }),
      lastUsed,
      ...(p.locked !== undefined && { locked: p.locked }),
    },
    ctx.settings,
    ctx.now(),
  );
  return {
    verdict,
    evidence,
    lastUsed: lastUsed?.toISOString() ?? null,
    worktree,
    sessionDirs: mine.map((s) => s.dir),
  };
}

export function plainItem(
  ctx: Ctx,
  p: Plan,
  inUse: boolean,
  inUseBy?: string,
): Pick<Item, 'verdict' | 'evidence' | 'lastUsed'> {
  let verdict: Verdict;
  let evidence: Evidence[];
  if (p.session !== undefined) {
    const { cwd, memoryFiles } = p.session;
    const orphan = cwd !== null && p.cwdError === undefined;
    const cwdEvidence: Evidence = orphan
      ? { check: 'cwd', status: 'ok', detail: `folder ${cwd} no longer exists` }
      : {
          check: 'cwd',
          status: 'unknown',
          detail:
            p.cwdError === undefined
              ? 'folder these chats ran in is not recorded'
              : `cannot check if folder ${cwd} still exists (${p.cwdError})`,
        };
    evidence = [
      cwdEvidence,
      ...(memoryFiles.length > 0
        ? [
            {
              check: 'memory',
              status: 'ok' as const,
              detail: `${memoryFiles.length} memory ${memoryFiles.length === 1 ? 'file' : 'files'}, will be kept`,
            },
          ]
        : []),
      inUseEvidence(inUse, inUseBy),
    ];
    verdict = inUse ? 'keep' : orphan ? 'safe' : 'check';
  } else {
    ({ verdict, evidence } = agedVerdict(
      {
        lastUsed: p.lastUsed,
        inUse,
        ...(inUseBy !== undefined && { inUseBy }),
        maxAgeDays: ctx.settings.agedDays,
        ...(p.kind === 'git-temp' && { maxAgeHours: GIT_TEMP_HOURS }),
      },
      ctx.now(),
    ));
    // A plain folder holding git work is never judged on age alone
    const trees: Evidence[] = [
      ...(p.gitTrees === undefined
        ? []
        : [
            {
              check: 'git-trees',
              status: 'fail' as const,
              detail: `contains git working trees: ${p.gitTrees.join(', ')}`,
            },
          ]),
      ...(p.insideGitTree === undefined
        ? []
        : [
            {
              check: 'git-trees',
              status: 'fail' as const,
              detail: `inside git working tree ${p.insideGitTree}`,
            },
          ]),
    ];
    evidence = [...trees, ...evidence];
    if (trees.length > 0 && verdict === 'safe') verdict = 'check';
  }
  return { verdict, evidence, lastUsed: p.lastUsed?.toISOString() ?? null };
}

// A user-dir is kept when any item found inside it is kept (compared on real paths)
export function keepContainers(items: Item[], plans: Plan[]): Item[] {
  const realOf = new Map(plans.map((p) => [p.id, p.realPath]));
  const within = (o: Item, i: Item): boolean =>
    inside(realOf.get(o.id) ?? o.path, realOf.get(i.id) ?? i.path);
  return items.map((i) => {
    if (i.kind !== 'user-dir') return i;
    const kept = items.filter((o) => o.verdict === 'keep' && within(o, i));
    if (kept.length === 0) return i;
    return {
      ...i,
      verdict: 'keep',
      evidence: [
        ...i.evidence,
        {
          check: 'contains-keep',
          status: 'fail',
          detail: `contains kept items: ${kept.map((o) => o.path).join(', ')}`,
        },
      ],
    };
  });
}
