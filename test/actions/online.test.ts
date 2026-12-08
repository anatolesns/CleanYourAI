import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkOnline } from '../../src/actions/online.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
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
  const fetches: string[] = [];
  const runner: Runner = (cmd, args, opts) => {
    if (cmd === 'gh' || cmd === 'glab') {
      const head = args[args.indexOf('--head') + 1] ?? '';
      const merged = head === 'feat';
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify(merged ? [{ number: 7, state: 'MERGED', url: 'u' }] : []),
        stderr: '',
        timedOut: false,
        missing: false,
      });
    }
    if (cmd === 'git' && args.includes('fetch')) fetches.push(opts?.cwd ?? '');
    return run(cmd, args, opts);
  };
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => NOW,
    run: runner,
  };
  return { ctx, fetches, root: dirname(home.paths.home) };
}

async function session(ctx: Ctx, name: string, cwd: string) {
  const dir = join(ctx.paths.projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify({ cwd })}\n`);
  const old = new Date('2029-01-01');
  await utimes(join(dir, 's.jsonl'), old, old);
}

async function githubRepo(root: string, sub: string) {
  const repo = await makeRepo(join(root, sub));
  const url = 'https://github.com/o/r.git';
  await git(repo.main, 'remote', 'set-url', 'origin', url);
  await git(repo.main, 'config', `url.file://${repo.bare}.insteadOf`, url);
  return repo;
}

describe('checkOnline', () => {
  it('fetches the item repo once and returns the merged worktree as safe', async () => {
    const { ctx, fetches, root } = await setup();
    await mkdir(join(root, 'a'));
    const repo = await githubRepo(root, 'a');
    const wt = await repo.addWorktree('feat');
    await writeFile(join(wt, 'f.txt'), 'x');
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'f');
    await utimes(join(wt, 'README.md'), new Date('2029-01-01'), new Date('2029-01-01'));
    await utimes(join(wt, 'f.txt'), new Date('2029-01-01'), new Date('2029-01-01'));
    await session(ctx, '-a', repo.main);
    const id = (await scan(ctx, { offline: true })).items.find((i) => i.path === wt)?.id ?? '';
    expect(id).not.toBe('');
    const item = await checkOnline(ctx, id);
    expect(fetches).toEqual([repo.main]);
    expect(item?.verdict).toBe('safe');
  });

  it('returns null without fetching for an unknown id', async () => {
    const { ctx, fetches } = await setup();
    expect(await checkOnline(ctx, 'nope')).toBeNull();
    expect(fetches).toEqual([]);
  });

  it('does not fetch for an item without a repo', async () => {
    const { ctx, fetches } = await setup();
    const dir = join(ctx.paths.claudeDir, 'debug', 'old');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'f'), 'x');
    const old = new Date('2020-01-01');
    await utimes(join(dir, 'f'), old, old);
    await utimes(dir, old, old);
    const items = (await scan(ctx, { offline: true })).items.filter(
      (i) => i.worktree?.repoPath == null,
    );
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) await checkOnline(ctx, i.id);
    expect(fetches).toEqual([]);
  });
});
