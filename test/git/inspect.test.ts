import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/core/exec.js';
import type { Runner } from '../../src/core/types.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import {
  fetchRepo,
  inspectWorktree as inspect,
  lastFetchAt,
  listWorktrees,
} from '../../src/git/inspect.js';
import { git, makeRepo } from '../helpers/fixtures.js';

let root: string;
let repo: Awaited<ReturnType<typeof makeRepo>>;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cya-git-')));
  repo = await makeRepo(root);
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function commit(cwd: string, file: string): Promise<void> {
  await writeFile(join(cwd, file), `${file}\n`);
  await git(cwd, 'add', file);
  await git(cwd, 'commit', '-q', '-m', file);
}

async function inspectWorktree(r: Runner, path: string, rebuildable: string[]) {
  const res = await inspect(r, path, rebuildable);
  if (res.status !== 'ok') throw new Error(`inspection ${res.status}`);
  return res.git;
}

describe('inspectWorktree', () => {
  it('clean pushed branch worktree', async () => {
    const wt = await repo.addWorktree('b');
    await commit(wt, 'a.txt');
    await git(wt, 'push', '-q', 'origin', 'b');
    await git(wt, 'fetch', '-q');
    const s = await inspectWorktree(run, wt, DEFAULT_SETTINGS.rebuildable);
    expect(s?.dirtyCount).toBe(0);
    expect(s?.remoteBranchesContainingHead).toEqual(['origin/b']);
    expect(s?.branch).toBe('b');
    expect(s?.mainRepoPath).toBe(repo.main);
    expect(s?.remoteUrl).toBe(`file://${repo.bare}`);
    expect(s?.lastCommitAt).toBeInstanceOf(Date);
    expect(s?.trackedLastModified).toBeInstanceOf(Date);
  });

  it('detached HEAD not on remote', async () => {
    const wt = await repo.addWorktree('d', { detached: true });
    await commit(wt, 'a.txt');
    const s = await inspectWorktree(run, wt, []);
    expect(s?.remoteBranchesContainingHead).toEqual([]);
    expect(s?.branch).toBeNull();
  });

  it('no upstream is not treated as unpushed when the commit is on the remote', async () => {
    const wt = await repo.addWorktree('nt');
    const s = await inspectWorktree(run, wt, []);
    expect(await git(wt, 'config', '--get', 'branch.nt.remote').catch(() => '')).toBe('');
    expect(s?.remoteBranchesContainingHead).toEqual(['origin/main']);
  });

  it('counts dirty, untracked and stash for this branch only', async () => {
    const wt = await repo.addWorktree('s');
    const other = await repo.addWorktree('o');
    await writeFile(join(other, 'README.md'), 'other\n');
    await git(other, 'stash', 'push', '-q');
    await writeFile(join(wt, 'README.md'), 'changed\n');
    await git(wt, 'stash', 'push', '-q');
    await writeFile(join(wt, 'README.md'), 'again\n');
    await writeFile(join(wt, 'new.txt'), 'n\n');
    const s = await inspectWorktree(run, wt, []);
    expect(s?.dirtyCount).toBe(2);
    expect(s?.stashCount).toBe(1);
  });

  it('counts untracked files even with status.showUntrackedFiles=no', async () => {
    const wt = await repo.addWorktree('cfg');
    await git(wt, 'config', 'status.showUntrackedFiles', 'no');
    await writeFile(join(wt, 'new.txt'), 'n\n');
    const s = await inspectWorktree(run, wt, []);
    expect(s?.dirtyCount).toBe(1);
  });

  it('separates rebuildable from handmade ignored files', async () => {
    const wt = await repo.addWorktree('ig');
    await writeFile(join(wt, '.gitignore'), 'node_modules\n.env\n');
    await git(wt, 'add', '.gitignore');
    await git(wt, 'commit', '-q', '-m', 'ignore');
    await mkdir(join(wt, 'node_modules'));
    await writeFile(join(wt, 'node_modules', 'x'), 'x');
    await writeFile(join(wt, '.env'), 'A=1');
    const s = await inspectWorktree(run, wt, DEFAULT_SETTINGS.rebuildable);
    expect(s?.handmadeIgnored).toEqual(['.env']);
  });

  it('known generated folders are rebuildable by path prefix (Husky v9 `.husky/_`)', async () => {
    const wt = await repo.addWorktree('husky');
    await mkdir(join(wt, '.husky', '_'), { recursive: true });
    await writeFile(join(wt, '.husky', '_', '.gitignore'), '*');
    await writeFile(join(wt, '.husky', '_', 'h'), '#!/bin/sh');
    await mkdir(join(wt, 'pkg', '.pytest_cache'), { recursive: true });
    await writeFile(join(wt, 'pkg', '.pytest_cache', '.gitignore'), '*');
    await writeFile(join(wt, 'pkg', '.pytest_cache', 'v'), 'x');
    await mkdir(join(wt, 'logs'));
    await writeFile(join(wt, 'logs', '.gitignore'), '*.log\n');
    await writeFile(join(wt, 'logs', 'a.log'), 'a');
    const s = await inspectWorktree(run, wt, DEFAULT_SETTINGS.rebuildable);
    expect(s.handmadeIgnored).toEqual(['logs/a.log']);
  });

  it('a hand-made folder whose own .gitignore is `*` keeps its files as hand-made', async () => {
    const wt = await repo.addWorktree('notes');
    await mkdir(join(wt, 'notes'));
    await writeFile(join(wt, 'notes', '.gitignore'), '*');
    await writeFile(join(wt, 'notes', 'todo.md'), 'mine');
    await mkdir(join(wt, '_'));
    await writeFile(join(wt, '_', '.gitignore'), '*');
    await writeFile(join(wt, '_', 'scratch'), 'mine');
    const s = await inspectWorktree(run, wt, DEFAULT_SETTINGS.rebuildable);
    expect(s.handmadeIgnored).toEqual(expect.arrayContaining([expect.stringMatching(/^notes\//)]));
    expect(s.handmadeIgnored).toEqual(expect.arrayContaining([expect.stringMatching(/^_\//)]));
  });

  it('is gone only when the main repo was deleted', async () => {
    const wt = await repo.addWorktree('gone');
    await rm(repo.main, { recursive: true });
    expect(await inspect(run, wt, [])).toEqual({ status: 'gone' });
  });

  it('any other git failure is a failed inspection with the first stderr line', async () => {
    const wt = await repo.addWorktree('broken');
    const gitdir = (await git(wt, 'rev-parse', '--absolute-git-dir')).trim();
    await writeFile(join(gitdir, 'index'), 'garbage');
    const res = await inspect(run, wt, []);
    expect(res.status).toBe('failed');
    expect(res.status === 'failed' && res.reason).toMatch(/^(fatal|error): .*index/);
    expect(res.status === 'failed' && res.reason).not.toContain('\n');
  });

  it('outside a repository is a failed inspection, not a gone repo', async () => {
    expect((await inspect(run, root, [])).status).toBe('failed');
  });

  it('does not use --path-format (git < 2.31)', async () => {
    const wt = await repo.addWorktree('old-git');
    const calls: string[][] = [];
    const rec: Runner = (cmd, args, opts) => {
      calls.push(args);
      return run(cmd, args, opts);
    };
    expect((await inspectWorktree(rec, wt, [])).mainRepoPath).toBe(repo.main);
    expect(calls.flat().some((a) => a.startsWith('--path-format'))).toBe(false);
  });
});

describe('listWorktrees', () => {
  it('lists main and linked worktrees', async () => {
    const wt = await repo.addWorktree('l');
    const det = await repo.addWorktree('dd', { detached: true });
    const list = await listWorktrees(run, repo.main);
    expect(list.map((w) => [w.path, w.branch, w.isMain])).toEqual(
      expect.arrayContaining([
        [repo.main, 'main', true],
        [wt, 'l', false],
        [det, null, false],
      ]),
    );
    expect(list).toHaveLength(3);
    expect(list[0]?.head).toMatch(/^[0-9a-f]{40}$/);
    expect(list.map((w) => w.locked)).toEqual([null, null, null]);
  });

  it('reports locked worktrees with their reason', async () => {
    const a = await repo.addWorktree('la');
    const b = await repo.addWorktree('lb');
    await git(repo.main, 'worktree', 'lock', a);
    await git(repo.main, 'worktree', 'lock', '--reason', 'usb', b);
    const list = await listWorktrees(run, repo.main);
    expect(list.map((w) => [w.path, w.locked])).toEqual([
      [repo.main, null],
      [a, ''],
      [b, 'usb'],
    ]);
  });
});

describe('fetchRepo', () => {
  it('fetch never prompts', async () => {
    await git(repo.main, 'remote', 'set-url', 'origin', 'https://127.0.0.1:9/x.git');
    expect(await fetchRepo(run, repo.main)).toBe(false);
  });

  it('succeeds on a local remote and records the fetch time', async () => {
    expect(await lastFetchAt(repo.main)).toBeNull();
    expect(await fetchRepo(run, repo.main)).toBe(true);
    expect(await lastFetchAt(repo.main)).toBeInstanceOf(Date);
  });
});
