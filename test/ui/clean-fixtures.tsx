import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { scan } from '../../src/scan/index.js';
import { readJournal } from '../../src/state/journal.js';
import { CleanScreen } from '../../src/ui/components/CleanScreen.js';
import type { Choice } from '../../src/ui/state/reducer.js';
import { git, makeHome, makeRepo } from '../helpers/fixtures.js';
import { mountInTerminal } from './terminal.js';

export const RIGHT = '\u001B[C';
export const LEFT = '\u001B[D';
export const DOWN = '\u001B[B';
export const ENTER = '\r';
export const ESC = '\u001B';
export const CTRL_C = '\u0003';
export const SPACE = ' ';

// each test file empties it after each test
export const cleanups: Array<() => Promise<void> | void> = [];

export async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

export async function session(ctx: Ctx, name: string, cwd: string): Promise<void> {
  const dir = join(ctx.paths.projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify({ cwd })}\n`);
}

// Real repos in a temp HOME; forges answer "no MR"; `git worktree remove` can be held
export async function setup() {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const gate = { hold: false, held: [] as Array<() => void> };
  const runner: Runner = async (cmd, args, opts) => {
    if (cmd === 'gh' || cmd === 'glab') {
      return { code: 0, stdout: '[]', stderr: '', timedOut: false, missing: false };
    }
    if (gate.hold && cmd === 'git' && args.includes('remove')) {
      await new Promise<void>((resolve) => gate.held.push(resolve));
    }
    return run(cmd, args, opts);
  };
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => new Date('2030-01-01T00:00:00Z'),
    run: runner,
  };
  const repo = await makeRepo(dirname(home.paths.home));
  await session(ctx, '-main', repo.main);
  return { ctx, repo, gate };
}

type Repo = Awaited<ReturnType<typeof makeRepo>>;

// Pushed and old: a `safe` worktree; `big` makes it a normal (not small) row
export async function pushed(repo: Repo, name: string, big = false): Promise<string> {
  const wt = await repo.addWorktree(name);
  if (big) {
    await writeFile(join(wt, 'big.bin'), Buffer.alloc(2_000_000, 1));
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'big');
  }
  await git(wt, 'push', '-q', '-u', 'origin', name);
  return wt;
}

// A local commit not on any remote: a `check` item that needs its own confirmation
export async function unpushed(repo: Repo, name: string): Promise<string> {
  const wt = await repo.addWorktree(name);
  await writeFile(join(wt, 'f.txt'), 'f');
  await git(wt, 'add', '.');
  await git(wt, 'commit', '-q', '-m', 'local');
  return wt;
}

export async function idOf(ctx: Ctx, path: string): Promise<string> {
  const item = (await scan(ctx, { offline: true, includeSkipped: true })).items.find(
    (i) => i.path === path,
  );
  if (item === undefined) throw new Error(`no item for ${path}`);
  return item.id;
}

export async function openClean(
  ctx: Ctx,
  selected: Record<string, Choice>,
  opts: { columns?: number; scanning?: boolean } = {},
) {
  const items = (await scan(ctx, { offline: true, includeSkipped: true })).items;
  const onClose = vi.fn();
  const forceExit = vi.fn();
  const screen = (scanning: boolean) => (
    <CleanScreen
      ctx={ctx}
      items={items}
      selected={selected}
      scanning={scanning}
      onClose={onClose}
      forceExit={forceExit}
    />
  );
  const term = mountInTerminal(screen(opts.scanning ?? false), {
    columns: opts.columns ?? 100,
    rows: 40,
  });
  cleanups.push(() => term.unmount());
  return { term, onClose, forceExit, scanDone: () => term.rerender(screen(false)) };
}

// opens the clean flow and waits for its preview
export async function openPreview(ctx: Ctx, selected: Record<string, Choice>) {
  const opened = await openClean(ctx, selected);
  await until(() => /\[ (Cancel|Back) \]/.test(opened.term.frame()), 'the preview');
  return opened;
}

export const journal = async (ctx: Ctx) =>
  (await readJournal(ctx.paths)).map((e) => [e.action, e.id] as const);
