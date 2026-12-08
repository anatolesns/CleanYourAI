import {
  chmod,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeClean, planClean, planTotals } from '../../src/actions/clean/index.js';
import { keptFilesId, restoreKeptFiles } from '../../src/actions/keep-files.js';
import { restore } from '../../src/actions/restore.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { readJournal } from '../../src/state/journal.js';
import { listQuarantine, restoreQuarantined, writeManifest } from '../../src/state/quarantine.js';
import { scan } from '../../src/scan/index.js';
import { git, makeHome, makeRepo } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const NOW = new Date('2030-01-01T00:00:00Z');
const yes = () => Promise.resolve(true);
const isRoot = process.getuid?.() === 0;

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

async function session(ctx: Ctx, name: string, cwd: string): Promise<string> {
  const dir = join(ctx.paths.projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify({ cwd })}\n`);
  return dir;
}

// A pushed worktree holding a hand-made `.env` and `uploads/a.png`, both git-ignored
async function setup(fail: (args: string[]) => boolean = () => false) {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const runner: Runner = (cmd, args, opts) =>
    cmd === 'git' && fail(args)
      ? Promise.resolve({ code: 1, stdout: '', stderr: 'boom', timedOut: false, missing: false })
      : run(cmd, args, opts);
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => NOW,
    run: runner,
  };
  const repo = await makeRepo(dirname(home.paths.home));
  await session(ctx, '-main', repo.main);
  const wt = await repo.addWorktree('envy');
  await writeFile(join(wt, '.gitignore'), '.env*\nuploads/\n');
  await git(wt, 'add', '.');
  await git(wt, 'commit', '-q', '-m', 'ignore');
  await git(wt, 'push', '-q', '-u', 'origin', 'envy');
  await writeFile(join(wt, '.env'), 'SECRET=1');
  await mkdir(join(wt, 'uploads', 'deep'), { recursive: true });
  await writeFile(join(wt, 'uploads', 'a.png'), 'png');
  await writeFile(join(wt, 'uploads', 'deep', 'b.txt'), 'b');
  await symlink('a.png', join(wt, 'uploads', 'link'));
  const sess = await session(ctx, '-envy', wt);
  const item = (await scan(ctx, { offline: true, includeSkipped: true })).items.find(
    (i) => i.path === wt,
  );
  if (item === undefined) throw new Error('no item');
  const plan = () =>
    planClean(ctx, [item.id], { offline: true, options: { [item.id]: { keepFiles: true } } });
  return { ctx, repo, wt, sess, id: item.id, plan };
}

const filesDir = (ctx: Ctx, id: string) => join(ctx.paths.dataDir, 'quarantine', keptFilesId(id));

describe('keepFiles', () => {
  it('plans a restorable step with the kept size', async () => {
    const { plan } = await setup();
    const p = await plan();
    expect(p.refused).toEqual([]);
    expect(p.steps[0]).toMatchObject({
      action: 'remove-worktree',
      keepFiles: true,
      restorable: true,
      notRestored: null,
      needsItemConfirm: true,
    });
    expect(p.steps[0]?.keptBytes).toBeGreaterThan(0);
    const kept = p.steps[0]?.keptBytes ?? 0;
    expect(planTotals(p)).toEqual({ freed: p.totalBytes - kept, quarantined: kept });
  });

  it('copies the files to quarantine, removes the worktree, and restore brings both back', async () => {
    const { ctx, repo, wt, id, plan } = await setup();
    const res = await executeClean(ctx, await plan(), yes);
    expect(res.aborted).toEqual([]);
    expect(res.done).toEqual([id]);
    expect(await exists(wt)).toBe(false);
    const payload = join(filesDir(ctx, id), 'payload');
    expect(await readFile(join(payload, '.env'), 'utf8')).toBe('SECRET=1');
    expect(await readFile(join(payload, 'uploads', 'a.png'), 'utf8')).toBe('png');
    expect(await readlink(join(payload, 'uploads', 'link'))).toBe('a.png');
    const q = (await listQuarantine(ctx.paths)).find((e) => e.id === keptFilesId(id));
    expect(q).toMatchObject({ originalPath: wt, expiresAt: '2030-01-08T00:00:00.000Z' });
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree?.keptFiles).toBe(keptFilesId(id));
    await expect(restoreQuarantined(ctx.paths, keptFilesId(id))).rejects.toThrow(
      'restore that worktree',
    );

    const msg = await restore(ctx, id);
    expect(msg).toContain(`Restored worktree ${wt}`);
    expect(msg).toContain('restored kept files .env, uploads/');
    expect(await readFile(join(wt, '.env'), 'utf8')).toBe('SECRET=1');
    expect(await readFile(join(wt, 'uploads', 'deep', 'b.txt'), 'utf8')).toBe('b');
    expect(await readlink(join(wt, 'uploads', 'link'))).toBe('a.png');
    expect(await exists(filesDir(ctx, id))).toBe(false);
    expect(await git(repo.main, 'worktree', 'list')).toContain(wt);
  });

  it('restore never overwrites a file present again, keeps its copy, and can be retried', async () => {
    const { ctx, wt, id, plan } = await setup();
    await executeClean(ctx, await plan(), yes);
    await mkdir(wt);
    await writeFile(join(wt, '.env'), 'NEW');
    const kept = keptFilesId(id);
    const payload = join(filesDir(ctx, id), 'payload');
    const msg = await restore(ctx, id);
    expect(msg).toContain(`not overwritten: .env (kept in quarantine as ${kept}`);
    expect(msg).toContain(`cya restore ${kept}`);
    expect(msg).toContain(payload);
    expect(msg).toContain(`not restored: Cannot restore: ${wt} already exists`);
    expect(await readFile(join(wt, '.env'), 'utf8')).toBe('NEW');
    expect(await readFile(join(wt, 'uploads', 'a.png'), 'utf8')).toBe('png');
    expect(await readFile(join(payload, '.env'), 'utf8')).toBe('SECRET=1');
    expect(await readdir(wt)).toEqual(
      expect.not.arrayContaining([expect.stringContaining('cya-tmp')]),
    );

    // The retry path: once the newer file is moved away, the kept one comes back
    await rm(join(wt, '.env'));
    expect(await restore(ctx, kept)).toBe('Restored kept files .env');
    expect(await readFile(join(wt, '.env'), 'utf8')).toBe('SECRET=1');
    expect(await exists(filesDir(ctx, id))).toBe(false);
  });

  it('cya restore <id>-files needs the worktree folder and names the payload', async () => {
    const { ctx, wt, id, plan } = await setup();
    await executeClean(ctx, await plan(), yes);
    const kept = keptFilesId(id);
    await expect(restore(ctx, kept)).rejects.toThrow(join(filesDir(ctx, id), 'payload'));
    await mkdir(wt);
    expect(await restore(ctx, kept)).toBe('Restored kept files .env, uploads/');
    expect(await readFile(join(wt, 'uploads', 'deep', 'b.txt'), 'utf8')).toBe('b');
    expect(await exists(filesDir(ctx, id))).toBe(false);
    expect((await readJournal(ctx.paths)).at(-1)).toMatchObject({ action: 'restore', id: kept });
  });

  it('never restores through a parent that leads outside the worktree', async () => {
    const { ctx, wt } = await setup();
    const outside = join(dirname(wt), 'outside');
    await mkdir(outside);
    const dir = join(ctx.paths.dataDir, 'quarantine', 'x-files');
    await mkdir(join(dir, 'payload', 'sub'), { recursive: true });
    await writeFile(join(dir, 'payload', 'sub', '.env'), 'S');
    await writeManifest(dir, {
      id: 'x-files',
      originalPath: wt,
      movedAt: NOW.toISOString(),
      expiresAt: NOW.toISOString(),
      sizeBytes: 1,
      entries: ['sub/.env'],
    });
    await symlink(outside, join(wt, 'sub'));
    expect(await restoreKeptFiles(ctx, 'x-files', wt)).toEqual({
      restored: [],
      skipped: [{ entry: 'sub/.env', reason: 'parent is outside the worktree' }],
    });
    expect(await readdir(outside)).toEqual([]);
    expect(await exists(join(dir, 'payload', 'sub', '.env'))).toBe(true);
  });

  it.skipIf(isRoot)(
    'restoreKeptFiles keeps the quarantine when an entry cannot be copied back',
    async () => {
      const { ctx, wt, id, plan } = await setup();
      await executeClean(ctx, await plan(), yes);
      await mkdir(join(wt, 'uploads'), { recursive: true });
      await writeFile(join(filesDir(ctx, id), 'payload', '.env'), 'x');
      await chmod(join(filesDir(ctx, id), 'payload', '.env'), 0o000);
      try {
        await expect(restoreKeptFiles(ctx, keptFilesId(id), wt)).rejects.toThrow(
          new RegExp(`kept files not restored: \\.env .*cya restore ${keptFilesId(id)}`),
        );
        expect(await exists(join(wt, '.env'))).toBe(false);
        expect(await exists(filesDir(ctx, id))).toBe(true);
      } finally {
        await chmod(join(filesDir(ctx, id), 'payload', '.env'), 0o600);
      }
    },
  );

  it.skipIf(isRoot)('a copy failure leaves the worktree, branch and sessions intact', async () => {
    const { ctx, repo, wt, sess, id, plan } = await setup();
    const p = await plan();
    await mkdir(join(wt, 'uploads', 'locked'));
    await chmod(join(wt, 'uploads', 'locked'), 0o000);
    try {
      const res = await executeClean(ctx, p, yes);
      expect(res.done).toEqual([]);
      expect(res.aborted).toEqual([
        { id, reason: expect.stringMatching(/^could not keep the hand-made files: /) },
      ]);
    } finally {
      await chmod(join(wt, 'uploads', 'locked'), 0o700);
    }
    expect(await readFile(join(wt, '.env'), 'utf8')).toBe('SECRET=1');
    expect(await exists(join(wt, 'uploads', 'a.png'))).toBe(true);
    expect(await exists(sess)).toBe(true);
    expect((await git(repo.main, 'branch', '--list', 'envy')).trim()).not.toBe('');
    expect(await exists(filesDir(ctx, id))).toBe(false);
    expect(await readJournal(ctx.paths)).toEqual([]);
  });

  it('a new hand-made file after the preview aborts the step', async () => {
    const { ctx, wt, id, plan } = await setup();
    const p = await plan();
    await writeFile(join(wt, '.env.local'), 'SECRET=2');
    const res = await executeClean(ctx, p, yes);
    expect(res.aborted).toEqual([
      {
        id,
        reason: expect.stringMatching(
          /^changed since the preview: ignored files: \.env, \.env\.local, uploads\//,
        ),
      },
    ]);
    expect(await exists(join(wt, '.env'))).toBe(true);
    expect(await exists(filesDir(ctx, id))).toBe(false);
  });

  it('refuses an item whose kept files are already in quarantine', async () => {
    const { ctx, id, plan } = await setup();
    await mkdir(filesDir(ctx, id), { recursive: true });
    const p = await plan();
    expect(p.steps).toEqual([]);
    expect(p.refused).toEqual([
      {
        id,
        reason: `kept files already in quarantine as ${keptFilesId(id)}: run cya restore ${keptFilesId(id)} or cya purge ${keptFilesId(id)} first`,
      },
    ]);
  });

  it('a failed archive drops the copy; a failed worktree removal keeps it', async () => {
    const archive = await setup();
    await mkdir(join(archive.ctx.paths.dataDir, 'archives'), { recursive: true });
    await writeFile(join(archive.ctx.paths.dataDir, 'archives', 'index.json'), 'garbage');
    const r1 = await executeClean(archive.ctx, await archive.plan(), yes);
    expect(r1.aborted[0]?.reason).toContain('corrupt');
    expect(await exists(filesDir(archive.ctx, archive.id))).toBe(false);
    expect(await exists(join(archive.wt, '.env'))).toBe(true);

    const remove = await setup((args) => args.includes('remove'));
    const r2 = await executeClean(remove.ctx, await remove.plan(), yes);
    expect(r2.aborted).toEqual([
      {
        id: remove.id,
        reason: expect.stringContaining(
          `the hand-made files stay in quarantine: restore them with cya restore ${keptFilesId(remove.id)} (files in ${join(filesDir(remove.ctx, remove.id), 'payload')})`,
        ),
      },
    ]);
    expect(await exists(join(filesDir(remove.ctx, remove.id), 'payload', '.env'))).toBe(true);
    expect(await exists(join(remove.wt, '.env'))).toBe(true);
  });

  it('is a no-op on a worktree without hand-made files', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('plain');
    await git(wt, 'push', '-q', '-u', 'origin', 'plain');
    const item = (await scan(ctx, { offline: true })).items.find((i) => i.path === wt);
    const id = item?.id ?? '';
    const p = await planClean(ctx, [id], { offline: true, options: { [id]: { keepFiles: true } } });
    expect(p.steps[0]).toMatchObject({ keepFiles: false, keptBytes: 0, restorable: true });
    await executeClean(ctx, p, yes);
    expect(await exists(filesDir(ctx, id))).toBe(false);
    const entry = (await readJournal(ctx.paths)).find((e) => e.action === 'remove-worktree');
    expect(entry?.worktree?.keptFiles).toBeNull();
  });
});
