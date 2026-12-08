import { mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeClean, planClean } from '../../src/actions/clean/index.js';
import { restore } from '../../src/actions/restore.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { createInterrupt } from '../../src/core/interrupt.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { readJournal } from '../../src/state/journal.js';
import { listQuarantine } from '../../src/state/quarantine.js';
import { scan } from '../../src/scan/index.js';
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

async function commit(dir: string, msg: string) {
  await writeFile(join(dir, `${msg.replace(/ /g, '-')}.txt`), msg);
  await git(dir, 'add', '.');
  await git(dir, 'commit', '-q', '-m', msg);
}

// A GitHub remote URL mapped onto the local bare repo: the forge stub sees github.com, git
// never leaves the disk
async function mergedRepo() {
  const env = await setup({ feat: 'MERGED' });
  const url = 'https://github.com/o/r.git';
  await git(env.repo.main, 'remote', 'set-url', 'origin', url);
  await git(env.repo.main, 'config', `url.file://${env.repo.bare}.insteadOf`, url);
  return env;
}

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

  it('keeps the branch of a squash-merged worktree (MR merged, commit not on remote)', async () => {
    const { ctx, repo } = await mergedRepo();
    const wt = await repo.addWorktree('feat');
    await commit(wt, 'feat');
    const head = (await git(wt, 'rev-parse', 'HEAD')).trim();
    const plan = await planClean(ctx, 'all-safe', { offline: false });
    const step = plan.steps.find((s) => s.item.path === wt);
    expect(step).toMatchObject({ deleteBranch: false, needsItemConfirm: false, restorable: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([]);
    expect(await exists(wt)).toBe(false);
    expect((await git(repo.main, 'rev-parse', 'refs/heads/feat')).trim()).toBe(head);
    await restore(ctx, step?.item.id ?? '');
    expect((await git(wt, 'rev-parse', 'HEAD')).trim()).toBe(head);
    expect((await git(wt, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('feat');
  });

  it('a merged PR with a later unpushed commit keeps the branch and the commit', async () => {
    const { ctx, repo } = await mergedRepo();
    const wt = await repo.addWorktree('feat');
    await commit(wt, 'merged part');
    await git(wt, 'push', '-q', '-u', 'origin', 'feat');
    await commit(wt, 'later work');
    const head = (await git(wt, 'rev-parse', 'HEAD')).trim();
    const plan = await planClean(ctx, 'all-safe', { offline: false });
    const step = plan.steps.find((s) => s.item.path === wt);
    expect(step).toMatchObject({ deleteBranch: false, needsItemConfirm: false });
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([step?.item.id]);
    expect((await git(repo.main, 'rev-parse', 'refs/heads/feat')).trim()).toBe(head);
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree?.branchDeleted).toBe(false);
  });

  it('hand-made ignored files make a worktree not restorable, and new ones abort it', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('envy');
    await writeFile(join(wt, '.gitignore'), '.env*\n');
    await commit(wt, 'ignore env');
    await git(wt, 'push', '-q', '-u', 'origin', 'envy');
    await writeFile(join(wt, '.env'), 'SECRET=1');
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({
      action: 'remove-worktree',
      restorable: false,
      notRestored: '.env',
      needsItemConfirm: true,
    });
    await writeFile(join(wt, '.env.local'), 'SECRET=2');
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([
      { id, reason: 'changed since the preview: ignored files: .env, .env.local' },
    ]);
    expect(await exists(join(wt, '.env'))).toBe(true);
  });

  it('reuses and journals a rescue branch left by an earlier attempt', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('det', { detached: true });
    await commit(wt, 'detached work');
    const id = await idOf(ctx, wt);
    await git(repo.main, 'branch', `cya/rescue/${id}`, (await git(wt, 'rev-parse', 'HEAD')).trim());
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]?.rescueBranch).toBe(`cya/rescue/${id}`);
    expect((await executeClean(ctx, plan, yes)).done).toEqual([id]);
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree?.rescueBranch).toBe(`cya/rescue/${id}`);
  });

  it('a journal write failure after removal is done with a warning', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('pushed');
    await git(wt, 'push', '-q', '-u', 'origin', 'pushed');
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    await mkdir(join(ctx.paths.dataDir, 'journal.jsonl'), { recursive: true });
    const res = await executeClean(ctx, plan, yes);
    const id = plan.steps[0]?.item.id ?? '';
    expect(res.done).toEqual([id]);
    expect(res.aborted).toEqual([]);
    expect(res.warnings).toEqual([
      { id, reason: expect.stringMatching(/^removed, but the journal could not be written/) },
    ]);
    expect(await exists(wt)).toBe(false);
  });

  it('keeps a pushed branch whose tip moved after the checks', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('pushed');
    await git(wt, 'push', '-q', '-u', 'origin', 'pushed');
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    const racing: Runner = async (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('remove')) {
        await commit(wt, 'late work');
      }
      return run(cmd, args, opts);
    };
    const res = await executeClean({ ...ctx, run: racing }, plan, yes);
    expect(res.done).toHaveLength(1);
    expect(await hasRef(repo.main, 'refs/heads/pushed')).toBe(true);
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree?.branchDeleted).toBe(false);
  });

  it('a journal write failure after a quarantine is done with a warning', async () => {
    const { ctx } = await setup();
    const aged = join(ctx.paths.claudeDir, 'debug', 'old');
    await mkdir(aged, { recursive: true });
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    await mkdir(join(ctx.paths.dataDir, 'journal.jsonl'), { recursive: true });
    const res = await executeClean(ctx, plan, yes);
    const id = plan.steps[0]?.item.id ?? '';
    expect(res.done).toEqual([id]);
    expect(res.aborted).toEqual([]);
    expect(res.warnings).toEqual([
      { id, reason: expect.stringMatching(/^quarantined, but the journal could not be written/) },
    ]);
    expect(await exists(aged)).toBe(false);
  });

  it('a journal write failure after an archive is done with a warning', async () => {
    const { ctx } = await setup();
    const dir = await session(ctx, '-gone', '/nonexistent/gone');
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    await mkdir(join(ctx.paths.dataDir, 'journal.jsonl'), { recursive: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([]);
    expect(res.warnings[0]?.reason).toMatch(/^archived, but the journal could not be written/);
    expect(await exists(dir)).toBe(false);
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

  it('a worktree whose main repo is gone is quarantined (restorable), not deleted', async () => {
    const { ctx, root, repo } = await setup();
    const wt = await repo.addWorktree('lost');
    await rm(repo.main, { recursive: true });
    ctx.settings.sources = [root];
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({
      action: 'quarantine',
      restorable: true,
      notRestored: null,
      needsItemConfirm: true,
    });
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([id]);
    expect(res.freedBytes).toBe(0);
    expect(res.quarantinedBytes).toBe(plan.steps[0]?.item.sizeBytes);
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
    expect(plan.steps[0]).toMatchObject({
      action: 'quarantine',
      deleteBranch: false,
      restorable: true,
    });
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

  it('never cleans a user-dir holding a dirty worktree, even when old', async () => {
    const { ctx, root, repo } = await setup();
    const tools = join(root, 'src', 'tools');
    await mkdir(tools, { recursive: true });
    const wt = join(tools, 'wt');
    await git(repo.main, 'worktree', 'add', '-q', '-b', 'wt', wt);
    await writeFile(join(wt, 'wip.txt'), 'wip');
    const old = new Date(NOW.getTime() - 68 * 24 * 3600_000);
    for (const p of [join(wt, 'wip.txt'), join(wt, 'README.md'), wt, tools])
      await utimes(p, old, old);
    ctx.settings.sources = [join(root, 'src')];
    const all = await planClean(ctx, 'all-safe', { offline: true });
    expect(all.steps.map((s) => s.item.path)).not.toContain(tools);
    const id = await idOf(ctx, tools);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps).toEqual([]);
    expect(plan.refused).toEqual([
      { id, reason: expect.stringContaining(`contains kept items: ${wt}`) },
    ]);
  });

  it('a worktree git cannot inspect is refused, never quarantined', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('broken');
    await git(wt, 'push', '-q', '-u', 'origin', 'broken');
    const gitdir = (await git(wt, 'rev-parse', '--absolute-git-dir')).trim();
    await writeFile(join(gitdir, 'index'), 'garbage');
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps).toEqual([]);
    expect(plan.refused).toEqual([
      { id, reason: expect.stringMatching(/^git inspection failed: /) },
    ]);
    expect(await exists(wt)).toBe(true);
  });

  it('a main clone with a commit reachable only from a local tag is refused', async () => {
    const { ctx, root, repo } = await setup();
    ctx.settings.sources = [root];
    await git(repo.main, 'commit', '-q', '--allow-empty', '-m', 'tagged only');
    await git(repo.main, 'tag', 'v-local');
    await git(repo.main, 'reset', '-q', '--hard', 'origin/main');
    const id = await idOf(ctx, repo.main);
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps).toEqual([]);
    expect(plan.refused).toEqual([
      { id, reason: expect.stringContaining('local commits not on any remote') },
    ]);
  });

  it('an interrupt during a step finishes and journals it, then stops before the next', async () => {
    const { ctx, repo } = await setup();
    const a = await repo.addWorktree('a');
    await git(a, 'push', '-q', '-u', 'origin', 'a');
    const b = await repo.addWorktree('b');
    await git(b, 'push', '-q', '-u', 'origin', 'b');
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    expect(plan.steps).toHaveLength(2);
    const exits: number[] = [];
    const interrupt = createInterrupt({ warn: () => undefined, exit: (c) => exits.push(c) });
    const signalling: Runner = (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('remove')) interrupt.onSignal('SIGINT');
      return run(cmd, args, opts);
    };
    const seen: unknown[] = [];
    const res = await executeClean({ ...ctx, run: signalling }, plan, yes, interrupt, (p) =>
      seen.push(p),
    );
    const [first, second] = plan.steps.map((s) => s.item.id);
    // an interrupted step is not reported as starting
    expect(seen).toEqual([{ index: 0, done: [], aborted: [] }]);
    expect(exits).toEqual([]);
    expect(res.done).toEqual([first]);
    expect(res.aborted).toEqual([{ id: second, reason: 'interrupted' }]);
    expect((await readJournal(ctx.paths)).map((e) => [e.action, e.id])).toEqual([
      ['remove-worktree', first],
    ]);
  });
  it('a stop during the re-check deletes nothing', async () => {
    const { ctx, repo } = await setup();
    const a = await repo.addWorktree('a');
    await git(a, 'push', '-q', '-u', 'origin', 'a');
    const plan = await planClean(ctx, 'all-safe', { offline: true });
    const id = plan.steps[0]?.item.id;
    const interrupt = createInterrupt({
      warn: () => undefined,
      exit: () => undefined,
      waitFirst: true,
    });
    // the first git call of the clean is the offline re-check
    const signalling: Runner = (cmd, args, opts) => {
      if (cmd === 'git' && !interrupt.requested()) interrupt.onSignal('SIGINT');
      return run(cmd, args, opts);
    };
    const res = await executeClean({ ...ctx, run: signalling }, plan, yes, interrupt);
    expect(res.done).toEqual([]);
    expect(res.aborted).toEqual([{ id, reason: 'interrupted' }]);
    expect(await exists(a)).toBe(true);
    expect(await readJournal(ctx.paths)).toEqual([]);
  });
});

describe('clean with ignoreAge', () => {
  const DAY = 24 * 3600_000;

  // A pushed, clean worktree last touched two days before NOW (threshold 7 d)
  async function recentWorktree() {
    const env = await setup();
    const wt = await env.repo.addWorktree('recent');
    await git(wt, 'push', '-q', '-u', 'origin', 'recent');
    const twoDays = new Date(NOW.getTime() - 2 * DAY);
    await utimes(join(wt, 'README.md'), twoDays, twoDays);
    return { ...env, wt, id: await idOf(env.ctx, wt) };
  }

  it('without the option a recent worktree stays a check item that needs confirmation', async () => {
    const { ctx, id } = await recentWorktree();
    const plan = await planClean(ctx, [id], { offline: true });
    expect(plan.steps[0]).toMatchObject({
      item: { verdict: 'check' },
      needsItemConfirm: true,
      ignoreAge: false,
      keepFiles: false,
    });
  });

  it('with the option and the per-item confirmation the worktree is removed', async () => {
    const { ctx, repo, wt, id } = await recentWorktree();
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    expect(plan.refused).toEqual([]);
    expect(plan.steps[0]).toMatchObject({
      item: { verdict: 'check' },
      needsItemConfirm: true,
      ignoreAge: true,
      keepFiles: false,
    });
    const asked: string[] = [];
    const res = await executeClean(ctx, plan, (s) => {
      asked.push(s.item.id);
      return Promise.resolve(true);
    });
    expect(asked).toEqual([id]);
    expect(res.aborted).toEqual([]);
    expect(res.done).toEqual([id]);
    expect(await exists(wt)).toBe(false);
    expect(await hasRef(repo.main, 'refs/heads/recent')).toBe(false);
  });

  it('declining the per-item confirmation keeps the worktree', async () => {
    const { ctx, wt, id } = await recentWorktree();
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    const res = await executeClean(ctx, plan, () => Promise.resolve(false));
    expect(res.aborted).toEqual([{ id, reason: 'not confirmed' }]);
    expect(await exists(wt)).toBe(true);
  });

  it('tolerates the age crossing the threshold before the re-check only when ignored', async () => {
    const { ctx, id } = await recentWorktree();
    const later = { ...ctx, now: () => new Date(NOW.getTime() + 10 * DAY) };
    const plain = await planClean(ctx, [id], { offline: true });
    expect((await executeClean(later, plain, yes)).aborted).toEqual([
      { id, reason: 'changed since the preview: checks now pass' },
    ]);
    const ignored = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    expect((await executeClean(later, ignored, yes)).done).toEqual([id]);
  });

  it('a file modified after the preview still aborts the step', async () => {
    const { ctx, repo, wt, id } = await recentWorktree();
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    await writeFile(join(wt, 'README.md'), 'changed\n');
    const res = await executeClean(ctx, plan, yes);
    expect(res.done).toEqual([]);
    expect(res.aborted).toEqual([
      { id, reason: expect.stringMatching(/^now keep: 1 uncommitted file/) },
    ]);
    expect(await exists(wt)).toBe(true);
    expect(await hasRef(repo.main, 'refs/heads/recent')).toBe(true);
  });

  it('a new hand-made ignored file keeps the item check but still aborts the step', async () => {
    const { ctx, wt, id } = await recentWorktree();
    await writeFile(join(wt, '.gitignore'), '.env*\n');
    await commit(wt, 'ignore env');
    await git(wt, 'push', '-q');
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    expect(plan.steps[0]).toMatchObject({ item: { verdict: 'check' }, ignoreAge: true });
    await writeFile(join(wt, '.env'), 'SECRET=1');
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([
      { id, reason: expect.stringMatching(/^changed since the preview: ignored files: \.env;/) },
    ]);
    expect(await exists(join(wt, '.env'))).toBe(true);
  });

  it('aborts when an ignored age becomes unknown before the re-check', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('session-only');
    await git(wt, 'rm', '-q', 'README.md');
    await git(wt, 'commit', '-q', '-m', 'empty');
    await git(wt, 'push', '-q', '-u', 'origin', 'session-only');
    const sess = await session(ctx, '-session-only', wt);
    const twoDays = new Date(NOW.getTime() - 2 * DAY);
    await utimes(join(sess, 's.jsonl'), twoDays, twoDays);
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    expect(plan.steps[0]).toMatchObject({ ignoreAge: true });
    await rm(sess, { recursive: true });
    const res = await executeClean(ctx, plan, yes);
    expect(res.aborted).toEqual([{ id, reason: expect.stringContaining('last use unknown') }]);
    expect(await exists(wt)).toBe(true);
  });

  it('refuses to ignore an unknown last use', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('bare-tree');
    await git(wt, 'rm', '-q', 'README.md');
    await git(wt, 'commit', '-q', '-m', 'empty');
    await git(wt, 'push', '-q', '-u', 'origin', 'bare-tree');
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    expect(plan.steps).toEqual([]);
    expect(plan.refused).toEqual([{ id, reason: 'last use unknown; age cannot be ignored' }]);
  });

  it('is a no-op on an item whose age is already past the threshold', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('old');
    await git(wt, 'push', '-q', '-u', 'origin', 'old');
    const id = await idOf(ctx, wt);
    const plan = await planClean(ctx, [id], {
      offline: true,
      options: { [id]: { ignoreAge: true } },
    });
    expect(plan.refused).toEqual([]);
    expect(plan.steps[0]).toMatchObject({ item: { verdict: 'safe' }, ignoreAge: false });
  });
});
