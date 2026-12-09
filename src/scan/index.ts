import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { diskUsage } from '../core/size.js';
import { itemId } from '../core/ids.js';
import type { Ctx, Item } from '../core/types.js';
import {
  detectClaudeAged,
  detectClaudeTmp,
  detectGitTemp,
  detectUserSourceDirs,
} from '../detect/others.js';
import { knownRepos, readSessionDirs, type SessionDir } from '../detect/claude-projects.js';
import { fetchRepo, lastFetchAt, listWorktrees } from '../git/inspect.js';
import { processesUsing } from '../platform/linux.js';
import { formatUsers } from '../verdict/aged.js';
import { archiveStats } from '../state/archive.js';
import { loadSkips, isSkipped } from '../state/skips.js';
import { classify } from '../verdict/groups.js';
import { inside, keepContainers, plainItem, real, worktreeItem, type Plan } from './items.js';

export interface ScanResult {
  schemaVersion: 1;
  generatedAt: string;
  items: Item[];
  skipped: number;
  archives: { count: number; bytes: number; error?: string };
  lastFetch: Record<string, string | null>;
}

const CONCURRENCY = 4;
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

type OnProgress = (done: number, total: number, repo: string) => void;

async function plan(
  ctx: Ctx,
  fetch: boolean,
  onProgress?: OnProgress,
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
  if (fetch) {
    let done = 0;
    await mapLimit([...repos], async (r) => {
      await fetchRepo(ctx.run, r);
      done += 1;
      try {
        onProgress?.(done, repos.size, r);
      } catch {
        // a faulty observer must not break the scan
      }
    });
  }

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
  // Claude names a project's temp folder like its session folder
  const cwds = new Map(sessions.flatMap((s) => (s.cwd === null ? [] : [[basename(s.dir), s.cwd]])));
  for (const c of [...aged, ...tmp, ...temp]) {
    const cwd = c.kind === 'claude-tmp' ? cwds.get(basename(c.path)) : undefined;
    await add({ ...c, ...(cwd !== undefined && { cwd }) });
  }
  for (const s of sessions) {
    const state = s.cwd === null ? { missing: true } : await missingOrError(s.cwd);
    if (state.missing || state.error !== undefined)
      await add({
        kind: 'session-dir',
        path: s.dir,
        lastUsed: s.lastActivity,
        session: s,
        ...(s.cwd !== null && { cwd: s.cwd }),
        ...(state.error !== undefined && { cwdError: state.error }),
      });
  }
  return { plans, sessions, repos: [...repos].sort() };
}

async function build(
  ctx: Ctx,
  opts: { offline: boolean; fetch: boolean; onlyId?: string; onProgress?: OnProgress },
) {
  const found = await plan(ctx, opts.fetch, opts.onProgress);
  const selected = found.plans.filter((p) => opts.onlyId === undefined || p.id === opts.onlyId);
  const containers = selected.filter((p) => p.kind === 'user-dir').map((p) => p.realPath);
  // Items inside a selected user-dir are needed to judge it
  const plans = found.plans.filter(
    (p) => selected.includes(p) || containers.some((c) => inside(p.realPath, c)),
  );
  const used = await processesUsing(plans.map((p) => p.path));
  const items = await mapLimit(plans, async (p): Promise<Item> => {
    const users = used.get(p.path);
    const inUse = users !== undefined;
    const inUseBy = users === undefined ? undefined : formatUsers(users);
    const body =
      p.kind === 'worktree'
        ? await worktreeItem(ctx, p, found.sessions, opts.offline, inUse, inUseBy)
        : plainItem(ctx, p, inUse, inUseBy);
    const size = await diskUsage(p.path);
    return {
      id: p.id,
      kind: p.kind,
      path: p.path,
      sizeBytes: size.bytes,
      partialSize: size.partial,
      ...(p.cwd !== undefined && { cwd: p.cwd }),
      ...body,
    };
  });
  return {
    items: keepContainers(items, plans)
      .filter((i) => opts.onlyId === undefined || i.id === opts.onlyId)
      .map((i) => ({ ...i, ...classify(i, ctx.settings, ctx.now()) })),
    repos: found.repos,
  };
}

export async function scan(
  ctx: Ctx,
  opts: { offline: boolean; includeSkipped?: boolean; onProgress?: OnProgress },
): Promise<ScanResult> {
  const { items, repos } = await build(ctx, {
    offline: opts.offline,
    fetch: !opts.offline,
    ...(opts.onProgress !== undefined && { onProgress: opts.onProgress }),
  });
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
