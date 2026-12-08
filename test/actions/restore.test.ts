import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeClean, planClean } from '../../src/actions/clean/index.js';
import { restore } from '../../src/actions/restore.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { appendJournal, latestFor } from '../../src/state/journal.js';
import { scan } from '../../src/scan/index.js';
import { git, makeHome, makeRepo } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const NOW = new Date('2030-01-01T00:00:00Z');

async function setup() {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const calls: string[][] = [];
  const runner: Runner = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    return run(cmd, args, opts);
  };
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => NOW,
    run: runner,
  };
  const repo = await makeRepo(dirname(home.paths.home));
  await session(ctx, '-main', repo.main);
  return { ctx, repo, calls };
}

async function session(ctx: Ctx, name: string, cwd: string) {
  const dir = join(ctx.paths.projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify({ cwd })}\n`);
  return dir;
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

async function cleanPath(ctx: Ctx, path: string, ids: 'all-safe' | string[] = 'all-safe') {
  const plan = await planClean(ctx, ids, { offline: true });
  const step = plan.steps.find((s) => s.item.path === path);
  if (step === undefined) throw new Error(`not planned: ${path}`);
  const res = await executeClean(ctx, { ...plan, steps: [step] }, () => Promise.resolve(true));
  expect(res.aborted).toEqual([]);
  return step.item.id;
}

async function ids(ctx: Ctx, paths: string[]): Promise<string[]> {
  const { items } = await scan(ctx, { offline: true });
  return paths.map((p) => items.find((i) => i.path === p)?.id ?? '');
}

async function pushedWorktree(repo: Awaited<ReturnType<typeof makeRepo>>, name: string) {
  const wt = await repo.addWorktree(name);
  await writeFile(join(wt, 'f.txt'), name);
  await git(wt, 'add', '.');
  await git(wt, 'commit', '-q', '-m', name);
  await git(wt, 'push', '-q', '-u', 'origin', name);
  return { wt, head: (await git(wt, 'rev-parse', 'HEAD')).trim() };
}

describe('restore', () => {
  it('restore recreates the worktree on the same commit', async () => {
    const { ctx, repo } = await setup();
    const { wt, head } = await pushedWorktree(repo, 'pushed');
    const sess = await session(ctx, '-pushed', wt);
    const id = await cleanPath(ctx, wt);
    expect(await exists(wt)).toBe(false);
    const msg = await restore(ctx, id);
    expect(msg).toContain(wt);
    expect((await git(wt, 'rev-parse', 'HEAD')).trim()).toBe(head);
    expect((await git(wt, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('pushed');
    expect(await exists(sess)).toBe(true);
    expect((await latestFor(ctx.paths, id))?.action).toBe('restore');
    await expect(restore(ctx, id)).rejects.toThrow(/Nothing to restore/);
  });

  it('restore reuses a kept branch and the rescue branch of a detached HEAD', async () => {
    const { ctx, repo } = await setup();
    const local = await repo.addWorktree('local');
    await git(local, 'commit', '-q', '--allow-empty', '-m', 'local');
    const det = await repo.addWorktree('det', { detached: true });
    await git(det, 'commit', '-q', '--allow-empty', '-m', 'det');
    const detHead = (await git(det, 'rev-parse', 'HEAD')).trim();
    const localId = await cleanPath(ctx, local, await ids(ctx, [local]));
    const detId = await cleanPath(ctx, det, await ids(ctx, [det]));
    await restore(ctx, localId);
    expect((await git(local, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('local');
    await restore(ctx, detId);
    expect((await git(det, 'rev-parse', 'HEAD')).trim()).toBe(detHead);
    expect((await git(det, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe(`cya/rescue/${detId}`);
  });

  it('restore fetches the commit from origin when it is gone locally', async () => {
    const { ctx, repo, calls } = await setup();
    const { wt, head } = await pushedWorktree(repo, 'gone');
    const id = await cleanPath(ctx, wt);
    await git(repo.main, 'update-ref', '-d', 'refs/remotes/origin/gone');
    await git(repo.main, 'reflog', 'expire', '--expire=now', '--all');
    await git(repo.main, 'gc', '-q', '--prune=now');
    await expect(git(repo.main, 'cat-file', '-e', `${head}^{commit}`)).rejects.toThrow();
    await restore(ctx, id);
    expect(calls).toContainEqual([
      'git',
      '-C',
      repo.main,
      'fetch',
      '--quiet',
      '--',
      'origin',
      head,
    ]);
    expect((await git(wt, 'rev-parse', 'HEAD')).trim()).toBe(head);
  });

  it('restore brings back a quarantined folder and an archive', async () => {
    const { ctx } = await setup();
    const aged = join(ctx.paths.claudeDir, 'debug', 'old');
    await mkdir(aged, { recursive: true });
    await writeFile(join(aged, 'f'), 'x');
    const orphan = await session(ctx, '-gone', '/nonexistent/gone');
    const agedId = await cleanPath(ctx, aged);
    const orphanId = await cleanPath(ctx, orphan);
    expect(await exists(aged)).toBe(false);
    expect(await exists(orphan)).toBe(false);
    expect(await restore(ctx, agedId)).toContain(aged);
    expect(await readFile(join(aged, 'f'), 'utf8')).toBe('x');
    expect(await restore(ctx, orphanId)).toContain(orphan);
    expect(await exists(join(orphan, 's.jsonl'))).toBe(true);
    expect((await latestFor(ctx.paths, orphanId))?.action).toBe('restore');
  });

  it('a failed worktree restore still restores its sessions, and can be retried', async () => {
    const { ctx, repo } = await setup();
    const { wt, head } = await pushedWorktree(repo, 'pushed');
    const sess = await session(ctx, '-pushed', wt);
    const id = await cleanPath(ctx, wt);
    await mkdir(wt);
    const msg = await restore(ctx, id);
    expect(msg).toContain(`Restored ${sess} from archive`);
    expect(msg).toContain(`not restored: Cannot restore: ${wt} already exists`);
    expect(await exists(join(sess, 's.jsonl'))).toBe(true);
    await rm(wt, { recursive: true });
    expect(await restore(ctx, id)).toContain(`Restored worktree ${wt}`);
    expect((await git(wt, 'rev-parse', 'HEAD')).trim()).toBe(head);
  });

  it('restore of an unknown id fails with a readable message', async () => {
    const { ctx } = await setup();
    await expect(restore(ctx, 'abc1234')).rejects.toThrow('Nothing to restore for abc1234');
  });
});

describe('restore journal validation', () => {
  it('never fetches a journal head that is not a commit id', async () => {
    const { ctx, repo, calls } = await setup();
    const path = join(dirname(repo.main), 'evil');
    await appendJournal(ctx.paths, {
      at: NOW.toISOString(),
      action: 'remove-worktree',
      id: 'w-evil',
      kind: 'worktree',
      path,
      sizeBytes: 0,
      verdict: 'safe',
      evidence: [],
      worktree: {
        repoPath: repo.main,
        remoteUrl: null,
        branch: null,
        head: '--upload-pack=touch /tmp/pwned',
        branchDeleted: false,
        rescueBranch: null,
      },
    });
    await expect(restore(ctx, 'w-evil')).rejects.toThrow(/invalid commit/);
    expect(calls.some((c) => c.includes('fetch'))).toBe(false);
  });

  it('fetches a missing commit with -- before the remote', async () => {
    const { ctx, repo, calls } = await setup();
    const path = join(dirname(repo.main), 'far');
    await appendJournal(ctx.paths, {
      at: NOW.toISOString(),
      action: 'remove-worktree',
      id: 'w-far',
      kind: 'worktree',
      path,
      sizeBytes: 0,
      verdict: 'safe',
      evidence: [],
      worktree: {
        repoPath: repo.main,
        remoteUrl: null,
        branch: null,
        head: 'a'.repeat(40),
        branchDeleted: false,
        rescueBranch: null,
      },
    });
    await expect(restore(ctx, 'w-far')).rejects.toThrow(/neither local nor on origin/);
    const fetch = calls.find((c) => c.includes('fetch'));
    expect(fetch?.slice(fetch.indexOf('fetch'))).toEqual([
      'fetch',
      '--quiet',
      '--',
      'origin',
      'a'.repeat(40),
    ]);
  });
});
