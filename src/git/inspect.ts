import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { GIT_ENV } from '../core/exec.js';
import type { Runner } from '../core/types.js';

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

const lines = (s: string): string[] => s.split('\n').filter((l) => l !== '');

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function parseStatus(raw: string): { dirtyCount: number; ignored: string[] } {
  const entries = raw.split('\0').filter((e) => e !== '');
  let dirtyCount = 0;
  const ignored: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? '';
    if (entry.startsWith('!! ')) {
      ignored.push(entry.slice(3));
      continue;
    }
    dirtyCount++;
    if (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C') i++;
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

export async function inspectWorktree(
  run: Runner,
  path: string,
  rebuildable: string[],
): Promise<GitState | null> {
  const git = (...args: string[]) => run('git', args, { cwd: path, env: GIT_ENV });
  const [common, head, status, stash, remotes, tracked] = await Promise.all([
    git('rev-parse', '--path-format=absolute', '--git-common-dir'),
    git('rev-parse', 'HEAD'),
    git('status', '--porcelain', '-z', '--ignored=matching'),
    git('stash', 'list', '--format=%gs'),
    git('branch', '-r', '--contains', 'HEAD'),
    git('ls-files', '-z'),
  ]);
  if ([common, head, status, stash, remotes, tracked].some((r) => r.code !== 0)) return null;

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
  const mainRepo = dirname(common.stdout.trim());

  return {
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
    handmadeIgnored: ignored.filter(
      (p) => !p.split('/').some((seg) => seg !== '' && rebuildable.includes(seg)),
    ),
    lastCommitAt:
      logRes.code === 0 && logRes.stdout.trim() !== ''
        ? new Date(Number(logRes.stdout.trim()) * 1000)
        : null,
    trackedLastModified: await newestMtime(
      path,
      tracked.stdout.split('\0').filter((f) => f !== ''),
    ),
  };
}

export async function listWorktrees(
  run: Runner,
  repo: string,
): Promise<{ path: string; head: string; branch: string | null; isMain: boolean }[]> {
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
