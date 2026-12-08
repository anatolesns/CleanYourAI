import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { diskUsage } from './core/size.js';
import { itemId } from './core/ids.js';
import type { Ctx, Evidence, Item, ItemKind, Verdict, WorktreeInfo } from './core/types.js';
import {
  detectClaudeAged,
  detectClaudeTmp,
  detectGitTemp,
  detectUserSourceDirs,
} from './detect/others.js';
import { knownRepos, readSessionDirs, type SessionDir } from './detect/claude-projects.js';
import { fetchRepo, inspectWorktree, lastFetchAt, listWorktrees } from './git/inspect.js';
import { forgeStatus, type ForgeStatus } from './git/forge.js';
import { pathsInUse } from './platform/linux.js';
import { archiveStats } from './state/archive.js';
import { loadSkips, isSkipped } from './state/skips.js';
import { agedVerdict, inUseEvidence } from './verdict/aged.js';
import { worktreeVerdict } from './verdict/worktree.js';

export interface ScanResult {
  schemaVersion: 1;
  generatedAt: string;
  items: Item[];
  skipped: number;
  archives: { count: number; bytes: number; error?: string };
  lastFetch: Record<string, string | null>;
}

type Plan = {
  id: string;
  realPath: string;
  kind: ItemKind;
  path: string;
  lastUsed: Date | null;
  mainClone?: boolean;
  session?: SessionDir;
  cwdError?: string;
  gitTrees?: string[];
  insideGitTree?: string;
  locked?: string;
};

const CONCURRENCY = 4;
const UNKNOWN_FORGE: ForgeStatus = { forge: null, state: 'unknown', ref: null, url: null };

async function mapLimit<T, R>(list: T[], fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(list.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  return out;
}

const inside = (path: string, dir: string): boolean => path.startsWith(dir + sep);

const real = (p: string): Promise<string> => realpath(p).catch(() => p);
const isDir = async (p: string): Promise<boolean> =>
  (await stat(p).catch(() => null))?.isDirectory() === true;

async function missingOrError(p: string): Promise<{ missing: boolean; error?: string }> {
  try {
    await stat(p);
    return { missing: false };
  } catch (e) {
    const code = typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : 'unknown';
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? { missing: true }
      : { missing: false, error: code };
  }
}

async function gitKind(path: string): Promise<'main' | 'linked' | null> {
  const s = await stat(join(path, '.git')).catch(() => null);
  if (s === null) return null;
  return s.isDirectory() ? 'main' : 'linked';
}

async function linkedMain(path: string): Promise<string | null> {
  const text = await readFile(join(path, '.git'), 'utf8').catch(() => '');
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  const gitdir = m?.[1];
  if (gitdir === undefined) return null;
  const main = dirname(dirname(dirname(gitdir)));
  return (await isDir(main)) ? main : null;
}

function newest(...dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((a, d) => (d !== null && (a === null || d > a) ? d : a), null);
}

async function plan(
  ctx: Ctx,
  fetch: boolean,
): Promise<{ plans: Plan[]; sessions: SessionDir[]; repos: string[] }> {
  const sessions = await readSessionDirs(ctx.paths);
  const repos = new Set(await knownRepos(sessions));
  const userDirs = await detectUserSourceDirs(ctx.settings.sources, ctx.paths);
  const kinds = await Promise.all(userDirs.map((c) => gitKind(c.path)));
  for (const [i, c] of userDirs.entries()) {
    if (kinds[i] === 'main') repos.add(c.path);
    if (kinds[i] === 'linked') {
      const main = await linkedMain(c.path);
      if (main !== null) repos.add(main);
    }
  }
  if (fetch) await mapLimit([...repos], (r) => fetchRepo(ctx.run, r));

  const [aged, tmp, temp, listed] = await Promise.all([
    detectClaudeAged(ctx.paths),
    detectClaudeTmp(ctx.paths),
    detectGitTemp([...repos]),
    Promise.all([...repos].map((r) => listWorktrees(ctx.run, r))),
  ]);
  const plans: Plan[] = [];
  const seen = new Set<string>();
  const add = async (p: Omit<Plan, 'id' | 'realPath'>): Promise<void> => {
    const realPath = await real(p.path);
    const key = `${p.kind}\0${realPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    plans.push({ ...p, id: itemId(p.kind, p.path), realPath });
  };
  for (const w of listed.flat().filter((w) => !w.isMain)) {
    if (await isDir(w.path)) {
      await add({
        kind: 'worktree',
        path: w.path,
        lastUsed: null,
        ...(w.locked !== null && { locked: w.locked }),
      });
    }
  }
  for (const [i, c] of userDirs.entries()) {
    const k = kinds[i];
    await add(
      k === null ? c : { kind: 'worktree', path: c.path, lastUsed: null, mainClone: k === 'main' },
    );
  }
  for (const c of [...aged, ...tmp, ...temp]) await add(c);
  for (const s of sessions) {
    const state = s.cwd === null ? { missing: true } : await missingOrError(s.cwd);
    if (state.missing || state.error !== undefined)
      await add({
        kind: 'session-dir',
        path: s.dir,
        lastUsed: s.lastActivity,
        session: s,
        ...(state.error !== undefined && { cwdError: state.error }),
      });
  }
  return { plans, sessions, repos: [...repos].sort() };
}

async function worktreeItem(
  ctx: Ctx,
  p: Plan,
  sessions: SessionDir[],
  offline: boolean,
  inUse: boolean,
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
    { inspection, forge, inUse, lastUsed, ...(p.locked !== undefined && { locked: p.locked }) },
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

function plainItem(
  ctx: Ctx,
  p: Plan,
  inUse: boolean,
): Pick<Item, 'verdict' | 'evidence' | 'lastUsed'> {
  let verdict: Verdict;
  let evidence: Evidence[];
  if (p.session !== undefined) {
    const { cwd, memoryFiles } = p.session;
    const orphan = cwd !== null && p.cwdError === undefined;
    const cwdEvidence: Evidence = orphan
      ? { check: 'cwd', status: 'ok', detail: `working directory ${cwd} no longer exists` }
      : {
          check: 'cwd',
          status: 'unknown',
          detail:
            p.cwdError === undefined
              ? 'working directory not recorded'
              : `cannot check working directory ${cwd} (${p.cwdError})`,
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
      inUseEvidence(inUse),
    ];
    verdict = inUse ? 'keep' : orphan ? 'safe' : 'check';
  } else {
    ({ verdict, evidence } = agedVerdict(
      {
        lastUsed: p.lastUsed,
        inUse,
        maxAgeDays: ctx.settings.agedDays,
        ...(p.kind === 'git-temp' && { maxAgeHours: 1 }),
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
function keepContainers(items: Item[], plans: Plan[]): Item[] {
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

async function build(ctx: Ctx, opts: { offline: boolean; fetch: boolean; onlyId?: string }) {
  const found = await plan(ctx, opts.fetch);
  const selected = found.plans.filter((p) => opts.onlyId === undefined || p.id === opts.onlyId);
  const containers = selected.filter((p) => p.kind === 'user-dir').map((p) => p.realPath);
  // Items inside a selected user-dir are needed to judge it
  const plans = found.plans.filter(
    (p) => selected.includes(p) || containers.some((c) => inside(p.realPath, c)),
  );
  const used = await pathsInUse(plans.map((p) => p.path));
  const items = await mapLimit(plans, async (p): Promise<Item> => {
    const inUse = used.has(p.path);
    const body =
      p.kind === 'worktree'
        ? await worktreeItem(ctx, p, found.sessions, opts.offline, inUse)
        : plainItem(ctx, p, inUse);
    const size = await diskUsage(p.path);
    return {
      id: p.id,
      kind: p.kind,
      path: p.path,
      sizeBytes: size.bytes,
      partialSize: size.partial,
      ...body,
    };
  });
  return {
    items: keepContainers(items, plans).filter(
      (i) => opts.onlyId === undefined || i.id === opts.onlyId,
    ),
    repos: found.repos,
  };
}

export async function scan(
  ctx: Ctx,
  opts: { offline: boolean; includeSkipped?: boolean },
): Promise<ScanResult> {
  const { items, repos } = await build(ctx, { offline: opts.offline, fetch: !opts.offline });
  const skips = await loadSkips(ctx.paths);
  const visible = items.filter((i) => !isSkipped(skips[i.id], i, ctx.now(), ctx.settings.skipDays));
  const fetched = await Promise.all(
    repos.map(async (r): Promise<[string, Date | null]> => [r, await lastFetchAt(r)]),
  );
  return {
    schemaVersion: 1,
    generatedAt: ctx.now().toISOString(),
    items: (opts.includeSkipped ? items : visible).sort((a, b) => b.sizeBytes - a.sizeBytes),
    skipped: items.length - visible.length,
    archives: await archiveStats(ctx.paths).catch((err: unknown) => ({
      count: 0,
      bytes: 0,
      error: err instanceof Error ? err.message : String(err),
    })),
    lastFetch: Object.fromEntries(fetched.map(([r, d]) => [r, d?.toISOString() ?? null])),
  };
}

export async function scanOne(
  ctx: Ctx,
  id: string,
  opts: { offline: boolean },
): Promise<Item | null> {
  const { items } = await build(ctx, { offline: opts.offline, fetch: false, onlyId: id });
  return items[0] ?? null;
}
