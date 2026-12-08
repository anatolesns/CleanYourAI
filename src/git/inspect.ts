import { readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { GIT_ENV } from '../core/exec.js';
import { exists } from '../core/fs.js';
import type { RunResult, Runner } from '../core/types.js';

export interface GitState {
  mainRepoPath: string | null;
  remoteUrl: string | null;
  branch: string | null;
  head: string;
  dirtyCount: number;
  stashCount: number;
  remoteBranchesContainingHead: string[];
  handmadeIgnored: string[];
  lastCommitAt: Date | null;
  trackedLastModified: Date | null;
}

export type Inspection =
  { status: 'ok'; git: GitState } | { status: 'gone' } | { status: 'failed'; reason: string };

const lines = (s: string): string[] => s.split('\n').filter((l) => l !== '');

function parseStatus(raw: string): { dirtyCount: number; ignored: string[] } {
  const entries = raw.split('\0').filter((e) => e !== '');
  let dirtyCount = 0;
  const ignored: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith('!! ')) {
      ignored.push(entry.slice(3));
      continue;
    }
    dirtyCount++;
  }
  return { dirtyCount, ignored };
}

async function newestMtime(dir: string, files: string[]): Promise<Date | null> {
  let newest: number | null = null;
  for (let i = 0; i < files.length; i += 128) {
    const times = await Promise.all(
      files.slice(i, i + 128).map((f) =>
        stat(join(dir, f)).then(
          (s) => s.mtimeMs,
          () => null,
        ),
      ),
    );
    for (const t of times) if (t !== null && (newest === null || t > newest)) newest = t;
  }
  return newest === null ? null : new Date(newest);
}

// Gone only when the `.git` file points to a gitdir or common dir that no longer exists
async function repoGone(path: string): Promise<boolean> {
  const text = await readFile(join(path, '.git'), 'utf8').catch(() => null);
  const gitdir = text === null ? undefined : /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
  if (gitdir === undefined) return false;
  const dir = resolve(path, gitdir);
  if (!(await exists(dir))) return true;
  const common = (await readFile(join(dir, 'commondir'), 'utf8').catch(() => '')).trim();
  return common !== '' && !(await exists(resolve(dir, common)));
}

// A rule is a run of path segments (`node_modules`, `.husky/_`) found anywhere in the path
function isRebuildable(path: string, rebuildable: string[]): boolean {
  const segs = path.split('/').filter((s) => s !== '');
  return rebuildable.some((rule) => {
    const parts = rule.split('/').filter((s) => s !== '');
    return segs.some((_, i) => parts.length > 0 && parts.every((p, j) => segs[i + j] === p));
  });
}

const failure = (r: RunResult): string =>
  r.missing
    ? 'git not found'
    : r.timedOut
      ? 'timed out'
      : (r.stderr.split('\n').find((l) => l.trim() !== '') ?? `exit ${String(r.code)}`).trim();

export async function inspectWorktree(
  run: Runner,
  path: string,
  rebuildable: string[],
): Promise<Inspection> {
  if (await repoGone(path)) return { status: 'gone' };
  const git = (...args: string[]) => run('git', args, { cwd: path, env: GIT_ENV });
  const [common, head, status, stash, remotes, tracked] = await Promise.all([
    git('rev-parse', '--git-common-dir'),
    git('rev-parse', 'HEAD'),
    git(
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=normal',
      '--no-renames',
      '--ignored=matching',
    ),
    git('stash', 'list', '--format=%gs'),
    git('branch', '-r', '--contains', 'HEAD'),
    git('ls-files', '-z'),
  ]);
  const failed = [common, head, status, stash, remotes, tracked].find((r) => r.code !== 0);
  if (failed !== undefined) return { status: 'failed', reason: failure(failed) };

  const [branchRes, urlRes, logRes] = await Promise.all([
    git('symbolic-ref', '--short', '-q', 'HEAD'),
    git('config', '--get', 'remote.origin.url'),
    git('log', '-1', '--format=%ct'),
  ]);
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() : null;
  const stashPrefixes =
    branch === null
      ? ['On (no branch):', 'WIP on (no branch):']
      : [`On ${branch}:`, `WIP on ${branch}:`];
  const { dirtyCount, ignored } = parseStatus(status.stdout);
  const mainRepo = dirname(resolve(path, common.stdout.trim()));

  const state: GitState = {
    mainRepoPath: (await exists(mainRepo)) ? mainRepo : null,
    remoteUrl: urlRes.code === 0 ? urlRes.stdout.trim() || null : null,
    branch,
    head: head.stdout.trim(),
    dirtyCount,
    stashCount: lines(stash.stdout).filter((l) => stashPrefixes.some((p) => l.startsWith(p)))
      .length,
    remoteBranchesContainingHead: lines(remotes.stdout)
      .map((l) => l.trim())
      .filter((l) => !l.includes(' -> ')),
    handmadeIgnored: ignored.filter((p) => !isRebuildable(p, rebuildable)),
    lastCommitAt:
      logRes.code === 0 && logRes.stdout.trim() !== ''
        ? new Date(Number(logRes.stdout.trim()) * 1000)
        : null,
    trackedLastModified: await newestMtime(
      path,
      tracked.stdout.split('\0').filter((f) => f !== ''),
    ),
  };
  return { status: 'ok', git: state };
}

export async function listWorktrees(
  run: Runner,
  repo: string,
): Promise<
  { path: string; head: string; branch: string | null; isMain: boolean; locked: string | null }[]
> {
  const r = await run('git', ['worktree', 'list', '--porcelain'], { cwd: repo, env: GIT_ENV });
  if (r.code !== 0) return [];
  return r.stdout
    .split('\n\n')
    .filter((b) => b.trim() !== '')
    .map((block, i) => {
      const field = (name: string): string | undefined =>
        lines(block)
          .find((l) => l.startsWith(`${name} `))
          ?.slice(name.length + 1);
      return {
        path: field('worktree') ?? '',
        head: field('HEAD') ?? '',
        branch: field('branch')?.replace(/^refs\/heads\//, '') ?? null,
        isMain: i === 0,
        // `locked` alone, or `locked <reason>`
        locked: lines(block).includes('locked') ? '' : (field('locked') ?? null),
      };
    });
}

export async function fetchRepo(run: Runner, repo: string): Promise<boolean> {
  const r = await run('git', ['fetch', '--all', '--prune', '--quiet'], {
    cwd: repo,
    env: GIT_ENV,
    timeoutMs: 30_000,
  });
  return r.code === 0;
}

export async function lastFetchAt(repo: string): Promise<Date | null> {
  for (const candidate of [join(repo, '.git', 'FETCH_HEAD'), join(repo, 'FETCH_HEAD')]) {
    const s = await stat(candidate).catch(() => null);
    if (s) return s.mtime;
  }
  return null;
}
