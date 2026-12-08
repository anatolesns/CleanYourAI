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

// A folder whose own .gitignore is just `*` holds generated files (Husky v9 `.husky/_/`)
async function selfIgnoring(path: string, ignored: string[]): Promise<Set<string>> {
  const verdicts = new Map<string, Promise<boolean>>();
  const ignoresAll = (dir: string): Promise<boolean> => {
    let v = verdicts.get(dir);
    if (v === undefined) {
      v = readFile(join(path, dir, '.gitignore'), 'utf8').then(
        (text) => {
          const rules = text
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l !== '' && !l.startsWith('#'));
          return rules.length === 1 && rules[0] === '*';
        },
        () => false,
      );
      verdicts.set(dir, v);
    }
    return v;
  };
  const found = new Set<string>();
  for (const entry of ignored) {
    const trimmed = entry.replace(/\/+$/, '');
    for (let d = entry.endsWith('/') ? trimmed : dirname(trimmed); d !== '.'; d = dirname(d)) {
      if (await ignoresAll(d)) {
        found.add(entry);
        break;
      }
    }
  }
  return found;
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
  const generated = await selfIgnoring(path, ignored);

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
    handmadeIgnored: ignored.filter(
      (p) =>
        !generated.has(p) && !p.split('/').some((seg) => seg !== '' && rebuildable.includes(seg)),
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
