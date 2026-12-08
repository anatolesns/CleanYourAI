import { mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeClean, planClean } from '../../src/actions/clean.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { readJournal } from '../../src/state/journal.js';
import { listQuarantine } from '../../src/state/quarantine.js';
import { scan } from '../../src/scan.js';
import { git, makeHome, makeRepo } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const NOW = new Date('2030-01-01T00:00:00Z');

async function setup(prs: Record<string, string> = {}) {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const runner: Runner = (cmd, args, opts) => {
    if (cmd === 'gh' || cmd === 'glab') {
      const branch = args[args.indexOf('--head') + 1] ?? '';
      const state = prs[branch];
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify(state === undefined ? [] : [{ number: 7, state, url: 'u' }]),
        stderr: '',
        timedOut: false,
        missing: false,
      });
    }
    return run(cmd, args, opts);
  };
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => NOW,
    run: runner,
  };
  const root = dirname(home.paths.home);
  const repo = await makeRepo(root);
  await session(ctx, '-main', repo.main);
  return { ctx, root, repo };
}

async function session(ctx: Ctx, name: string, cwd: string, memory: Record<string, string> = {}) {
  const dir = join(ctx.paths.projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify({ cwd })}\n`);
  for (const [file, text] of Object.entries(memory)) {
    await mkdir(join(dir, 'memory'), { recursive: true });
    await writeFile(join(dir, 'memory', file), text);
  }
  return dir;
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

const hasRef = async (repo: string, ref: string): Promise<boolean> =>
  git(repo, 'rev-parse', '--verify', '-q', ref).then(
    () => true,
    () => false,
  );

async function idOf(ctx: Ctx, path: string): Promise<string> {
  const item = (await scan(ctx, { offline: true, includeSkipped: true })).items.find(
    (i) => i.path === path,
  );
  if (item === undefined) throw new Error(`no item for ${path}`);
  return item.id;
}

const yes = () => Promise.resolve(true);

describe('clean', () => {
  it('removes a safe worktree, deletes its pushed branch, archives its sessions', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('pushed');
    await git(wt, 'push', '-q', '-u', 'origin', 'pushed');
    const sess = await session(ctx, '-pushed', wt);
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    const step = plan.steps.find((s) => s.item.path === wt);
    expect(step).toMatchObject({
      action: 'remove-worktree',
      deleteBranch: true,
      rescueBranch: null,
      needsItemConfirm: false,
      restorable: true,
    });
    expect(plan.totalBytes).toBeGreaterThan(0);
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([]);
    expect(res.done).toContain(step?.item.id);
    expect(res.freedBytes).toBeGreaterThan(0);
    expect(await exists(wt)).toBe(false);
    expect(await exists(sess)).toBe(false);
    expect(await hasRef(repo.main, 'refs/heads/pushed')).toBe(false);
    expect(await git(repo.main, 'worktree', 'list')).not.toContain(wt);
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree).toMatchObject({
      repoPath: repo.main,
      branch: 'pushed',
      branchDeleted: true,
      rescueBranch: null,
    });
    const index = JSON.parse(
      await readFile(join(ctx.paths.dataDir, 'archives', 'index.json'), 'utf8'),
    );
    expect(index[0]).toMatchObject({
      id: step?.item.id,
      originalDirs: [sess],
      pinnedMemory: false,
    });
  });

  it('deletes the branch of a squash-merged worktree (MR merged, commit not on remote)', async () => {
    const { ctx, repo } = await setup({ feat: 'MERGED' });
    await git(repo.main, 'remote', 'set-url', 'origin', 'https://github.com/o/r.git');
    await git(
      repo.main,
      'config',
      `url.file://${repo.bare}.insteadOf`,
      'https://github.com/o/r.git',
    );
    const wt = await repo.addWorktree('feat');
    await writeFile(join(wt, 'f.txt'), 'f');
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'feat');
    const plan = await planClean(ctx, 'all-safe', { offline: false });
    const step = plan.steps.find((s) => s.item.path === wt);
    expect(step).toMatchObject({ deleteBranch: true, needsItemConfirm: false, restorable: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([]);
    expect(await exists(wt)).toBe(false);
    expect(await hasRef(repo.main, 'refs/heads/feat')).toBe(false);
  });

  it('keeps the branch of an unpushed, unmerged worktree', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('local');
    await writeFile(join(wt, 'f.txt'), 'f');
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'local');
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({
      deleteBranch: false,
      needsItemConfirm: true,
      restorable: true,
    });
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([id]);
    expect(await exists(wt)).toBe(false);
    expect(await hasRef(repo.main, 'refs/heads/local')).toBe(true);
  });

  it('creates a rescue branch for an unpushed detached HEAD (check item)', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('det', { detached: true });
    await writeFile(join(wt, 'f.txt'), 'f');
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'detached work');
    const head = (await git(wt, 'rev-parse', 'HEAD')).trim();
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({
      rescueBranch: `cya/rescue/${id}`,
      deleteBranch: false,
      needsItemConfirm: true,
      restorable: true,
    });
    expect(plan.steps[0]?.item.verdict).toBe('check');
    const asked: string[] = [];
    const no = await executeClean(ctx, plan, (s) => {
      asked.push(s.item.id);
      return Promise.resolve(false);
    });
    expect(asked).toEqual([id]);
    expect(no.aborted).toEqual([{ id, reason: 'not confirmed' }]);
    expect(await exists(wt)).toBe(true);
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([id]);
    expect(await exists(wt)).toBe(false);
    expect((await git(repo.main, 'rev-parse', `cya/rescue/${id}`)).trim()).toBe(head);
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree).toMatchObject({ head, branch: null, rescueBranch: `cya/rescue/${id}` });
  });

  it('refuses keep items, all-safe skips check items', async () => {
    const { ctx, repo } = await setup();
    const dirty = await repo.addWorktree('dirty');
    await writeFile(join(dirty, 'wip.txt'), 'wip');
    const det = await repo.addWorktree('det', { detached: true });
    await git(det, 'commit', '-q', '--allow-empty', '-m', 'x');
    const pushed = await repo.addWorktree('pushed');
    await git(pushed, 'push', '-q', '-u', 'origin', 'pushed');
    const dirtyId = await idOf(ctx, dirty);
    const detId = await idOf(ctx, det);
    const plan = await planClean(ctx, [dirtyId, detId, 'nope'], { offline: true });
    expect(plan.steps.map((s) => s.item.id)).toEqual([detId]);
    expect(plan.refused).toEqual([
      { id: dirtyId, reason: expect.stringContaining('1 uncommitted file') },
      { id: 'nope', reason: 'not found' },
    ]);
    const all = await planClean(ctx, 'all-safe', { offline: true });
    expect(all.steps.map((s) => s.item.path)).toEqual([pushed]);
  });

  it('aborts a step when a file was modified after planning', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('pushed');
    await git(wt, 'push', '-q', '-u', 'origin', 'pushed');
    const aged = join(ctx.paths.claudeDir, 'debug', 'old');
    await mkdir(aged, { recursive: true });
    await writeFile(join(aged, 'f'), 'x');
    const gone = join(ctx.paths.claudeDir, 'debug', 'gone');
    await mkdir(gone, { recursive: true });
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    expect(plan.steps.map((s) => s.item.path).sort()).toEqual([wt, aged, gone].sort());
    await writeFile(join(wt, 'README.md'), 'changed\n');
    await utimes(join(aged, 'f'), NOW, NOW);
    await rm(gone, { recursive: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([]);
    const reasons = Object.fromEntries(
      res.aborted.map((a) => [plan.steps.find((s) => s.item.id === a.id)?.item.path, a.reason]),
    );
    expect(reasons[wt]).toMatch(/^now keep: 1 uncommitted file/);
    expect(reasons[aged]).toMatch(/^no longer safe: idle/);
    expect(reasons[gone]).toBe('no longer exists');
    expect(await exists(wt)).toBe(true);
    expect(await hasRef(repo.main, 'refs/heads/pushed')).toBe(true);
    expect(await exists(aged)).toBe(true);
  });

  it('memory of a worktree session is merged into the main repo memory before archiving', async () => {
    const { ctx, repo } = await setup();
    const mainSession = join(ctx.paths.projectsDir, '-main');
    await mkdir(join(mainSession, 'memory'), { recursive: true });
    await writeFile(join(mainSession, 'memory', 'MEMORY.md'), '- [x](x.md)\n');
    const wt = await repo.addWorktree('pushed');
    await git(wt, 'push', '-q', '-u', 'origin', 'pushed');
    await session(ctx, '-pushed', wt, { 'a.md': 'learned', 'MEMORY.md': '- [a](a.md)\n' });
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    expect(plan.steps[0]?.memory?.target).toBe(join(mainSession, 'memory'));
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([]);
    expect(await readFile(join(mainSession, 'memory', 'a.md'), 'utf8')).toBe('learned');
    expect(await readFile(join(mainSession, 'memory', 'MEMORY.md'), 'utf8')).toBe(
      '- [x](x.md)\n- [a](a.md)\n',
    );
    const actions = (await readJournal(ctx.paths)).map((e) => e.action);
    expect(actions).toEqual(['memory-merge', 'remove-worktree']);
  });

  it('archives an orphan session dir with its memory pinned', async () => {
    const { ctx } = await setup();
    const dir = await session(ctx, '-gone', '/nonexistent/gone', { 'a.md': 'm' });
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    expect(plan.steps.map((s) => [s.item.path, s.action])).toEqual([[dir, 'archive-sessions']]);
    expect(plan.steps[0]?.memory?.target).toBeNull();
    await executeClean(ctx, plan, yes);
    expect(await exists(dir)).toBe(false);
    const index = JSON.parse(
      await readFile(join(ctx.paths.dataDir, 'archives', 'index.json'), 'utf8'),
    );
    expect(index[0]).toMatchObject({ originalDirs: [dir], pinnedMemory: true });
  });

  it('quarantines aged Claude folders', async () => {
    const { ctx } = await setup();
    const aged = join(ctx.paths.claudeDir, 'debug', 'old');
    await mkdir(aged, { recursive: true });
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    expect(plan.steps.map((s) => s.action)).toEqual(['quarantine']);
    await executeClean(ctx, plan, yes);
    expect(await exists(aged)).toBe(false);
    expect((await listQuarantine(ctx.paths)).map((q) => q.originalPath)).toEqual([aged]);
    expect((await readJournal(ctx.paths)).map((e) => e.action)).toEqual(['quarantine']);
  });

  it('a failed archive aborts the item with the worktree, branch and sessions untouched', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('pushed');
    await git(wt, 'push', '-q', '-u', 'origin', 'pushed');
    const sess = await session(ctx, '-pushed', wt);
    await mkdir(join(ctx.paths.dataDir, 'archives'), { recursive: true });
    await writeFile(join(ctx.paths.dataDir, 'archives', 'index.json'), 'garbage');
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([]);
    expect(res.aborted[0]?.reason).toContain('corrupt');
    expect(await exists(wt)).toBe(true);
    expect(await exists(sess)).toBe(true);
    expect(await hasRef(repo.main, 'refs/heads/pushed')).toBe(true);
    expect(await readJournal(ctx.paths)).toEqual([]);
  });

  it('a worktree whose main repo is gone is not restorable and is quarantined, not deleted', async () => {
    const { ctx, root, repo } = await setup();
    const wt = await repo.addWorktree('lost');
    await rm(repo.main, { recursive: true });
    ctx.settings.sources = [root];
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({ restorable: false, needsItemConfirm: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([id]);
    expect((await listQuarantine(ctx.paths)).map((q) => q.originalPath)).toEqual([wt]);
  });

  it('a main clone is quarantined, never git-removed, and refused with unpushed local work', async () => {
    const { ctx, root, repo } = await setup();
    ctx.settings.sources = [root];
    const mainSession = await session(ctx, '-main', repo.main, { 'a.md': 'm' });
    const id = await idOf(ctx, repo.main);
    await git(repo.main, 'branch', 'side');
    await git(repo.main, 'switch', '-q', 'side');
    await git(repo.main, 'commit', '-q', '--allow-empty', '-m', 'unpushed');
    await git(repo.main, 'switch', '-q', 'main');
    const refused = await planClean(ctx, [id], { offline: true });
    expect(refused.refused).toEqual([
      { id, reason: expect.stringContaining('local commits not on any remote') },
    ]);
    await git(repo.main, 'branch', '-q', '-D', 'side');
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({ deleteBranch: false, restorable: true });
    expect(plan.steps[0]?.memory?.target).toBeNull();
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([id]);
    expect((await listQuarantine(ctx.paths)).map((q) => q.originalPath)).toEqual([repo.main]);
    expect(await exists(mainSession)).toBe(false);
    const index = JSON.parse(
      await readFile(join(ctx.paths.dataDir, 'archives', 'index.json'), 'utf8'),
    );
    expect(index[0]).toMatchObject({ originalDirs: [mainSession], pinnedMemory: true });
  });
});
