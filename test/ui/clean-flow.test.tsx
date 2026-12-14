import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/ui/components/App.js';
import { git } from '../helpers/fixtures.js';
import {
  CTRL_C,
  DOWN,
  ENTER,
  ESC,
  LEFT,
  RIGHT,
  SPACE,
  cleanups,
  exists,
  idOf,
  journal,
  openClean,
  openPreview,
  pushed,
  setup,
  unpushed,
  until,
} from './clean-fixtures.js';
import { mountInTerminal } from './terminal.js';

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

describe('clean flow: preview', () => {
  it('opens on Cancel; Enter right away deletes nothing', async () => {
    const { ctx, repo } = await setup();
    const a = await pushed(repo, 'a');
    const { term, onClose } = await openPreview(ctx, { [await idOf(ctx, a)]: {} });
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
    const { term, onClose } = await openPreview(ctx, { [await idOf(ctx, a)]: {} });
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
    const { term } = await openPreview(ctx, { [await idOf(ctx, wt)]: { keepFiles: true } });
    const frame = term.frame();
    expect(frame).toMatch(/keeps \.env, uploads\/ \([\d.]+ k?B, 7 d\)/);
    expect(frame).toMatch(/to quarantine [\d.]+ k?B \(7 d\)/);
  });

  it('a plan with nothing to do shows the refused items and Back only', async () => {
    const { ctx } = await setup();
    const { term, onClose } = await openPreview(ctx, { 'no-such-item': {} });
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
    const { term, onClose } = await openPreview(ctx, { [ids[0]]: {}, [ids[1]]: {} });
    await term.press(RIGHT);
    expect(term.frame()).toContain('> [ Delete 2 items ]');
    await term.press(ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    const frame = term.frame();
    expect(frame).toContain('2 done');
    expect(frame).toContain('✓ worktree a');
    expect(frame).toContain('✓ worktree b');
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
    const { term } = await openPreview(ctx, { [await idOf(ctx, wt)]: {} });
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('anyway?'), 'the item confirmation');
    const frame = term.frame();
    expect(frame).toContain('Delete worktree local anyway?');
    expect(frame).toContain('> [ No ]');
    expect(frame).not.toContain('> [ Yes ]');
    await term.press(ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    expect(term.frame()).toContain('✗ worktree local: not confirmed');
    expect(await exists(wt)).toBe(true);
    expect(await journal(ctx)).toEqual([]);
  });

  it('Escape on the item confirmation answers No; → Enter answers Yes', async () => {
    const { ctx, repo } = await setup();
    const kept = await unpushed(repo, 'kept');
    // the bigger one comes first in the main list, so it is asked first
    await writeFile(join(kept, 'big.bin'), Buffer.alloc(2_000_000, 1));
    await git(kept, 'add', '.');
    await git(kept, 'commit', '-q', '-m', 'big');
    const gone = await unpushed(repo, 'gone');
    const { term } = await openPreview(ctx, {
      [await idOf(ctx, gone)]: {},
      [await idOf(ctx, kept)]: {},
    });
    await term.press(RIGHT, ENTER);
    await until(
      () => term.frame().includes('Delete worktree kept anyway?'),
      'the first confirmation',
    );
    await term.press(ESC);
    await until(
      () => term.frame().includes('Delete worktree gone anyway?'),
      'the second confirmation',
    );
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    expect(term.frame()).toContain('✗ worktree kept: not confirmed');
    expect(await exists(kept)).toBe(true);
    expect(await exists(gone)).toBe(false);
  });

  it('Escape during a step finishes and journals it, then runs nothing else', async () => {
    const { ctx, repo, gate } = await setup();
    const paths = { a: await pushed(repo, 'a'), b: await pushed(repo, 'b') };
    const ids = { a: await idOf(ctx, paths.a), b: await idOf(ctx, paths.b) };
    const { term, forceExit } = await openPreview(ctx, { [ids.a]: {}, [ids.b]: {} });
    gate.hold = true;
    await term.press(RIGHT, ENTER);
    await until(() => gate.held.length === 1, 'the first removal');
    // a selection keyed by ids does not promise an order
    const first = /Cleaning 1\/2 · worktree (a|b)/.exec(term.frame())?.[1] === 'b' ? 'b' : 'a';
    const second = first === 'a' ? 'b' : 'a';
    expect(term.frame()).toContain(`Cleaning 1/2 · worktree ${first}`);
    await term.press(ESC);
    expect(term.frame()).toContain('finishing the current item');
    gate.held[0]?.();
    await until(() => term.frame().includes('Clean interrupted'), 'the summary');
    const frame = term.frame();
    expect(frame).toContain(`✓ worktree ${first}`);
    expect(frame).toContain(`✗ worktree ${second}: interrupted`);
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
    const { term, forceExit } = await openPreview(ctx, { [id]: {} });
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

describe('clean flow: screen and order', () => {
  it('a narrow terminal shows a notice and ignores keys but Escape', async () => {
    const { ctx, repo } = await setup();
    const a = await pushed(repo, 'a');
    const { term, onClose } = await openClean(ctx, { [await idOf(ctx, a)]: {} }, { columns: 70 });
    await new Promise((r) => setTimeout(r, 300));
    expect(term.frame()).toContain('Please widen the terminal');
    await term.press(RIGHT, ENTER);
    expect(onClose).not.toHaveBeenCalled();
    term.resize(100, 40);
    await until(() => term.frame().includes('[ Cancel ]'), 'the preview');
    expect(term.frame()).toContain('> [ Cancel ]');
    term.resize(70, 40);
    await term.press(ESC);
    expect(onClose).toHaveBeenCalledWith(false);
    expect(await exists(a)).toBe(true);
  });

  it('plans only once the background online check is over', async () => {
    const { ctx, repo } = await setup();
    const a = await pushed(repo, 'a');
    const { term, scanDone } = await openClean(
      ctx,
      { [await idOf(ctx, a)]: {} },
      { scanning: true },
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(term.frame()).toContain('waiting for the online check');
    scanDone();
    await until(() => term.frame().includes('[ Cancel ]'), 'the preview');
  });

  it('runs the steps in the order of the main list', async () => {
    const { ctx, repo, gate } = await setup();
    const small = await pushed(repo, 'small');
    const big = await pushed(repo, 'big', true);
    const { term } = await openPreview(ctx, {
      [await idOf(ctx, small)]: {},
      [await idOf(ctx, big)]: {},
    });
    gate.hold = true;
    await term.press(RIGHT, ENTER);
    await until(() => gate.held.length === 1, 'the first removal');
    expect(term.frame()).toContain('Cleaning 1/2 · worktree big');
    gate.hold = false;
    gate.held[0]?.();
    await until(() => term.frame().includes('Clean finished'), 'the summary');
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
      () => term.frame().includes('Safe to delete') && !term.frame().includes('Checking remotes'),
      'the online scan',
    );
    // unfold "Safe to delete", select the first item, move to the second
    await term.press(RIGHT, DOWN, SPACE, DOWN);
    const before = term.frame();
    expect(before).toMatch(/> {3}\[ \] worktree +beta/);
    await term.press(ENTER);
    expect(term.frame()).toContain('enter run   esc back');
    await term.press(ESC);
    const after = term.frame();
    expect(after).toMatch(/> {3}\[ \] worktree +beta/);
    expect(after).toMatch(/ {4}\[x\] worktree +alpha/);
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
      () => term.frame().includes('Safe to delete') && !term.frame().includes('Checking remotes'),
      'the online scan',
    );
    await term.press(SPACE);
    for (let i = 0; i < 20 && !/> +\[ Clean selection/.test(term.frame()); i++) {
      await term.press(DOWN);
    }
    await term.press(ENTER);
    await until(() => term.frame().includes('[ Cancel ]'), 'the preview');
    await term.press(RIGHT, ENTER);
    await until(() => term.frame().includes('Clean finished'), 'the summary');
    await term.press(ESC);
    await until(
      () =>
        term.frame().includes('Selected: 0 items') &&
        !term.frame().includes('Safe to delete') &&
        !term.frame().includes('Checking remotes'),
      'the rescan',
    );
    expect(await exists(alpha)).toBe(false);
  });
});
