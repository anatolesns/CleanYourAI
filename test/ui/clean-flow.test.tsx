import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { scan } from '../../src/scan/index.js';
import { readJournal } from '../../src/state/journal.js';
import { App } from '../../src/ui/components/App.js';
import { CleanScreen } from '../../src/ui/components/CleanScreen.js';
import type { Choice } from '../../src/ui/state/reducer.js';
import { git, makeHome, makeRepo } from '../helpers/fixtures.js';
import { mountInTerminal } from './terminal.js';

const RIGHT = '\u001B[C';
const LEFT = '\u001B[D';
const DOWN = '\u001B[B';
const ENTER = '\r';
const ESC = '\u001B';
const CTRL_C = '\u0003';
const SPACE = ' ';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

async function session(ctx: Ctx, name: string, cwd: string): Promise<void> {
  const dir = join(ctx.paths.projectsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 's.jsonl'), `${JSON.stringify({ cwd })}\n`);
}

// Real repos in a temp HOME; forges answer "no MR"; `git worktree remove` can be held
async function setup() {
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
async function pushed(repo: Repo, name: string, big = false): Promise<string> {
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
async function unpushed(repo: Repo, name: string): Promise<string> {
  const wt = await repo.addWorktree(name);
  await writeFile(join(wt, 'f.txt'), 'f');
  await git(wt, 'add', '.');
  await git(wt, 'commit', '-q', '-m', 'local');
  return wt;
}

async function idOf(ctx: Ctx, path: string): Promise<string> {
  const item = (await scan(ctx, { offline: true, includeSkipped: true })).items.find(
    (i) => i.path === path,
  );
  if (item === undefined) throw new Error(`no item for ${path}`);
  return item.id;
}

async function openClean(ctx: Ctx, selected: Record<string, Choice>) {
  const items = (await scan(ctx, { offline: true, includeSkipped: true })).items;
  const onClose = vi.fn();
  const forceExit = vi.fn();
  const term = mountInTerminal(
    <CleanScreen
      ctx={ctx}
      items={items}
      selected={selected}
      onClose={onClose}
      forceExit={forceExit}
    />,
    { columns: 100, rows: 40 },
  );
  cleanups.push(() => term.unmount());
  await until(() => /\[ (Cancel|Back) \]/.test(term.frame()), 'the preview');
  return { term, onClose, forceExit };
}

const journal = async (ctx: Ctx) =>
  (await readJournal(ctx.paths)).map((e) => [e.action, e.id] as const);

describe('clean flow: preview', () => {
  it('opens on Cancel; Enter right away deletes nothing', async () => {
    const { ctx, repo } = await setup();
    const a = await pushed(repo, 'a');
    const { term, onClose } = await openClean(ctx, { [await idOf(ctx, a)]: {} });
    const frame = term.frame();
    expect(frame).toContain('About to clean 1 item');
    expect(frame).toContain('remove-worktree');
    expect(frame).toContain('> [ Cancel ]');
    expect(frame).toContain('[ Delete 1 item ]');
    expect(frame).not.toContain('> [ Delete');
    await term.press(ENTER);
    expect(onClose).toHaveBeenCalledWith(false);
    expect(await exists(a)).toBe(true);
    expect(await journal(ctx)).toEqual([]);
  });

  it('Escape and a move back to Cancel delete nothing either', async () => {
    const { ctx, repo } = await setup();
    const a = await pushed(repo, 'a');
    const { term, onClose } = await openClean(ctx, { [await idOf(ctx, a)]: {} });
    await term.press(RIGHT, LEFT, ENTER);
    expect(onClose).toHaveBeenCalledWith(false);
    await term.press(ESC);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(await exists(a)).toBe(true);
  });

  it('shows the size kept in quarantine for keepFiles', async () => {
    const { ctx, repo } = await setup();
    const wt = await repo.addWorktree('envy');
    await writeFile(join(wt, '.gitignore'), '.env*\nuploads/\n');
    await git(wt, 'add', '.');
    await git(wt, 'commit', '-q', '-m', 'ignore');
    await git(wt, 'push', '-q', '-u', 'origin', 'envy');
    await writeFile(join(wt, '.env'), 'SECRET=1');
    await mkdir(join(wt, 'uploads'), { recursive: true });
    await writeFile(join(wt, 'uploads', 'a.png'), 'png');
    const { term } = await openClean(ctx, { [await idOf(ctx, wt)]: { keepFiles: true } });
    const frame = term.frame();
    expect(frame).toMatch(/keeps \.env, uploads\/ \([\d.]+ k?B, 7 d\)/);
    expect(frame).toMatch(/to quarantine [\d.]+ k?B \(7 d\)/);
  });

  it('a plan with nothing to do shows the refused items and Back only', async () => {
    const { ctx } = await setup();
    const { term, onClose } = await openClean(ctx, { 'no-such-item': {} });
    const frame = term.frame();
    expect(frame).toContain('no-such-item: not found');
    expect(frame).toContain('> [ Back ]');
    expect(frame).not.toContain('Cancel');
    expect(frame).not.toContain('Delete');
    await term.press(RIGHT, ENTER);
    expect(onClose).toHaveBeenCalledWith(false);
  });
});

describe('clean flow: run', () => {
  it('→ then Enter deletes the safe items and shows the summary', async () => {
    const { ctx, repo } = await setup();
    const a = await pushed(repo, 'a');
    const b = await pushed(repo, 'b');
    const ids = [await idOf(ctx, a), await idOf(ctx, b)];
    const { term, onClose } = await openClean(ctx, { [ids[0]]: {}, [ids[1]]: {} });
    await term.press(RIGHT);
    expect(term.frame()).toContain('> [ Delete 2 items ]');
    await term.press(ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    const frame = term.frame();
    expect(frame).toContain('2 done');
    expect(frame).toContain('✓ a');
    expect(frame).toContain('✓ b');
    expect(await exists(a)).toBe(false);
    expect(await exists(b)).toBe(false);
    expect((await journal(ctx)).map(([action]) => action)).toEqual([
      'remove-worktree',
      'remove-worktree',
    ]);
    await term.press(ENTER);
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('asks for a check item with No first; Enter keeps it', async () => {
    const { ctx, repo } = await setup();
    const wt = await unpushed(repo, 'local');
    const { term } = await openClean(ctx, { [await idOf(ctx, wt)]: {} });
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('anyway?'), 'the item confirmation');
    const frame = term.frame();
    expect(frame).toContain('Delete local anyway?');
    expect(frame).toContain('> [ No ]');
    expect(frame).not.toContain('> [ Yes ]');
    await term.press(ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    expect(term.frame()).toContain('✗ local: not confirmed');
    expect(await exists(wt)).toBe(true);
    expect(await journal(ctx)).toEqual([]);
  });

  it('Escape on the item confirmation answers No; → Enter answers Yes', async () => {
    const { ctx, repo } = await setup();
    const kept = await unpushed(repo, 'kept');
    const gone = await unpushed(repo, 'gone');
    const ids = [await idOf(ctx, kept), await idOf(ctx, gone)];
    const { term } = await openClean(ctx, { [ids[0]]: {}, [ids[1]]: {} });
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('Delete kept anyway?'), 'the first confirmation');
    await term.press(ESC);
    await until(() => term.frame().includes('Delete gone anyway?'), 'the second confirmation');
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    expect(term.frame()).toContain('✗ kept: not confirmed');
    expect(await exists(kept)).toBe(true);
    expect(await exists(gone)).toBe(false);
  });

  it('Escape during a step finishes and journals it, then runs nothing else', async () => {
    const { ctx, repo, gate } = await setup();
    const paths = { a: await pushed(repo, 'a'), b: await pushed(repo, 'b') };
    const ids = { a: await idOf(ctx, paths.a), b: await idOf(ctx, paths.b) };
    const { term, forceExit } = await openClean(ctx, { [ids.a]: {}, [ids.b]: {} });
    gate.hold = true;
    await term.press(RIGHT, ENTER);
    await until(() => gate.held.length === 1, 'the first removal');
    // a selection keyed by ids does not promise an order
    const first = /Cleaning 1\/2 · (a|b)/.exec(term.frame())?.[1] === 'b' ? 'b' : 'a';
    const second = first === 'a' ? 'b' : 'a';
    expect(term.frame()).toContain(`Cleaning 1/2 · ${first}`);
    await term.press(ESC);
    expect(term.frame()).toContain('finishing the current item');
    gate.held[0]?.();
    await until(() => term.frame().includes('Clean interrupted'), 'the summary');
    const frame = term.frame();
    expect(frame).toContain(`✓ ${first}`);
    expect(frame).toContain(`✗ ${second}: interrupted`);
    expect(forceExit).not.toHaveBeenCalled();
    expect(gate.held).toHaveLength(1);
    expect(await exists(paths[first])).toBe(false);
    expect(await exists(paths[second])).toBe(true);
    expect(await journal(ctx)).toEqual([['remove-worktree', ids[first]]]);
  });

  it('a second interrupt forces the stop and names the step in progress', async () => {
    const { ctx, repo, gate } = await setup();
    const a = await pushed(repo, 'a');
    const id = await idOf(ctx, a);
    const { term, forceExit } = await openClean(ctx, { [id]: {} });
    gate.hold = true;
    await term.press(RIGHT, ENTER);
    await until(() => gate.held.length === 1, 'the removal');
    await term.press(ESC, CTRL_C);
    expect(forceExit).toHaveBeenCalledTimes(1);
    expect(forceExit).toHaveBeenCalledWith(130, expect.stringContaining(`while cleaning ${id}`));
    // the test stands in for the exit: let the step end before the temp HOME goes
    gate.held[0]?.();
    await until(() => term.frame().includes('Clean interrupted'), 'the end of the step');
  });
});

describe('App', () => {
  it('opens the item menu from a real row and comes back with cursor and selection', async () => {
    const { ctx, repo } = await setup();
    await pushed(repo, 'alpha', true);
    await pushed(repo, 'beta', true);
    const term = mountInTerminal(<App ctx={ctx} forceExit={vi.fn()} />, {
      columns: 100,
      rows: 30,
    });
    cleanups.push(() => term.unmount());
    await until(
      () => term.frame().includes('Safe now') && !term.frame().includes('checking'),
      'the online scan',
    );
    // unfold "Safe now", select the first item, move to the second
    await term.press(RIGHT, DOWN, SPACE, DOWN);
    const before = term.frame();
    expect(before).toMatch(/> {3}\[ \] beta/);
    await term.press(ENTER);
    expect(term.frame()).toContain('enter run   esc back');
    await term.press(ESC);
    const after = term.frame();
    expect(after).toMatch(/> {3}\[ \] beta/);
    expect(after).toMatch(/ {4}\[x\] alpha/);
    expect(after).toContain('Selected: 1 item');
  });

  it('cleans the selection, then rescans with the selection cleared', async () => {
    const { ctx, repo } = await setup();
    const alpha = await pushed(repo, 'alpha', true);
    const term = mountInTerminal(<App ctx={ctx} forceExit={vi.fn()} />, {
      columns: 100,
      rows: 30,
    });
    cleanups.push(() => term.unmount());
    await until(
      () => term.frame().includes('Safe now') && !term.frame().includes('checking'),
      'the online scan',
    );
    await term.press(SPACE);
    for (let i = 0; i < 20 && !/> +▶ Clean selection/.test(term.frame()); i++) {
      await term.press(DOWN);
    }
    await term.press(ENTER);
    await until(() => term.frame().includes('[ Cancel ]'), 'the preview');
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    await term.press(ESC);
    await until(
      () => term.frame().includes('Selected: 0 items') && !term.frame().includes('Safe now'),
      'the rescan',
    );
    expect(await exists(alpha)).toBe(false);
  });
});
