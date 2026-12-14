import { readFile } from 'node:fs/promises';
import { Text } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import type { Blocker, Ctx, Evidence, Group, Item } from '../../src/core/types.js';
import { ActionMenu } from '../../src/ui/components/ActionMenu.js';
import { useUi } from '../../src/ui/hooks/useUi.js';
import { makeHome } from '../helpers/fixtures.js';
import { mountInTerminal } from './terminal.js';

const DOWN = '\u001B[B';
const ENTER = '\r';
const ESC = '\u001B';
const BACKSPACE = '\u007F';

function make(group: Group, blockers: Blocker[], evidence: Evidence[] = []): Item {
  return {
    id: 'wt-1',
    kind: 'worktree',
    path: '/w/wt-1',
    sizeBytes: 679_000_000,
    partialSize: false,
    lastUsed: null,
    verdict: group === 'keep' ? 'keep' : 'check',
    evidence,
    worktree: { repoPath: '/r', remoteUrl: null, branch: 'feat/x', head: 'abc' },
    group,
    blockers,
  };
}

const idle: Blocker = {
  check: 'idle',
  status: 'fail',
  text: 'used 3 d ago, cya waits 7 days after last use',
  remedies: ['ignore-age'],
};
const handmade: Blocker = {
  check: 'handmade-ignored',
  status: 'fail',
  text: 'ignored files would be lost: .env, playwright-report/',
  remedies: ['keep-files', 'mark-rebuildable'],
  entries: ['.env', 'playwright-report/'],
};
const review: Blocker = {
  check: 'review',
  status: 'unknown',
  text: 'MR state unknown',
  remedies: ['check-online'],
};
const decide = make('decide', [idle, handmade, review]);

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function open(item: Item, refresh = vi.fn(() => Promise.resolve())) {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => new Date('2030-01-01T00:00:00Z'),
    run: () => Promise.reject(new Error('no process expected')),
  };
  const items = [item];
  function Harness() {
    const { state, dispatch } = useUi(items, 0, () => undefined);
    // the real app opens the menu from the list; here it starts open
    if (state.screen.name !== 'menu')
      return <Text>{`main ${JSON.stringify(state.selected)}`}</Text>;
    return (
      <ActionMenu
        ctx={ctx}
        item={item}
        selected={item.id in state.selected}
        refresh={refresh}
        dispatch={dispatch}
      />
    );
  }
  const term = mountInTerminal(<Harness />, { columns: 100, rows: 30 });
  cleanups.push(() => term.unmount());
  // group row, then the item row, then Enter opens the menu
  await term.press(ENTER, DOWN, ENTER);
  return { term, ctx, refresh };
}

describe('ActionMenu', () => {
  it('offers the entries that lift the blockers of a decide item', async () => {
    const { term } = await open(decide);
    const frame = term.frame();
    expect(frame).toContain('Select');
    expect(frame).toContain(
      'Keep these files and select (.env, playwright-report/ → quarantine 7 d)',
    );
    expect(frame).toContain('Delete anyway and select (used 3 d ago)');
    expect(frame).toContain('Check online');
    expect(frame.match(/Mark playwright-report as rebuildable/g)).toHaveLength(1);
    expect(frame).not.toContain('Mark .env');
    expect(frame).toContain('esc back');
  });

  it('selects with ignoreAge and returns to the main screen', async () => {
    const { term } = await open(decide);
    await term.press(DOWN, DOWN, ENTER);
    expect(term.frame()).toBe('main {"wt-1":{"ignoreAge":true}}');
  });

  it('merges the keep-files choice into the selection', async () => {
    const { term } = await open(decide);
    await term.press(DOWN, ENTER);
    expect(term.frame()).toBe('main {"wt-1":{"keepFiles":true}}');
  });

  it('selects the item like space does with the first entry', async () => {
    const { term } = await open(decide);
    await term.press(ENTER);
    expect(term.frame()).toBe('main {"wt-1":{"ignoreAge":true}}');
  });

  it('marks a folder as rebuildable, saves it and refreshes the item', async () => {
    const { term, ctx, refresh } = await open(decide);
    await term.press(DOWN, DOWN, DOWN, DOWN, ENTER);
    expect(term.frame()).toContain('Pattern: playwright-report');
    expect(term.frame()).toContain('applies to all repositories');
    await term.press(...Array<string>(17).fill(BACKSPACE));
    await term.press('.', 'e', 'n', 'v', ENTER);
    expect(term.frame()).toContain('must not contain a segment starting with .env');
    await term.press(ESC);
    expect(term.frame()).toContain('Check online');
    await term.press(DOWN, ENTER);
    await term.press(ENTER);
    expect(await readFile(ctx.paths.configFile, 'utf8')).toContain('playwright-report');
    expect(ctx.settings.rebuildable).toContain('playwright-report');
    expect(refresh).toHaveBeenCalledWith('wt-1');
  });

  it('shows the whole push command and goes back with Escape', async () => {
    const pushed: Evidence = { check: 'pushed', status: 'fail', detail: 'not on any remote' };
    const blocker: Blocker = {
      check: 'pushed',
      status: 'fail',
      text: 'commit not on any remote',
      remedies: ['show-push'],
    };
    const { term } = await open(make('risk', [blocker], [pushed]));
    await term.press(DOWN, ENTER);
    expect(term.frame()).toContain("git -C '/w/wt-1' push -u origin 'HEAD:refs/heads/feat/x'");
    await term.press(ESC);
    expect(term.frame()).toContain('Show push command');
  });

  it('checks online with a waiting message, then refreshes', async () => {
    let done: () => void = () => undefined;
    const refresh = vi.fn(() => new Promise<void>((r) => (done = r)));
    const { term } = await open(make('decide', [review]), refresh);
    await term.press(DOWN, ENTER);
    expect(term.frame()).toContain('checking…');
    done();
    await term.press();
    expect(refresh).toHaveBeenCalledWith('wt-1');
  });

  it('goes back with Escape while checking online; the late result closes nothing', async () => {
    let done: () => void = () => undefined;
    const refresh = vi.fn(() => new Promise<void>((r) => (done = r)));
    const { term } = await open(make('decide', [review]), refresh);
    await term.press(DOWN, ENTER);
    expect(term.frame()).toContain('checking…');
    await term.press(ESC);
    expect(term.frame()).toBe('main {}');
    // reopen the menu on the same item before the check ends
    await term.press(ENTER);
    expect(term.frame()).toContain('Check online');
    done();
    await new Promise((r) => setTimeout(r, 50));
    expect(refresh).toHaveBeenCalledWith('wt-1');
    expect(term.frame()).toContain('Check online');
  });

  it('offers only the processes for a keep item', async () => {
    const use: Blocker = {
      check: 'in-use',
      status: 'fail',
      text: 'in use by node (pid 4121)',
      remedies: ['show-process'],
    };
    const { term } = await open(make('keep', [use]));
    const frame = term.frame();
    expect(frame).toContain('Show processes');
    expect(frame).not.toContain('Select');
    await term.press(ENTER);
    expect(term.frame()).toContain('in use by node (pid 4121)');
  });

  it('a narrow terminal shows a notice and ignores keys but Escape', async () => {
    const { term } = await open(decide);
    term.resize(70, 30);
    await new Promise((r) => setTimeout(r, 50));
    await term.press(DOWN, ENTER);
    expect(term.frame()).toContain('Please widen the terminal');
    term.resize(100, 30);
    await new Promise((r) => setTimeout(r, 50));
    expect(term.frame()).toMatch(/> Select/);
    term.resize(70, 30);
    await new Promise((r) => setTimeout(r, 50));
    await term.press(ESC);
    expect(term.frame()).toBe('main {}');
  });

  it('says so when there is nothing to do', async () => {
    const { term } = await open(make('keep', []));
    expect(term.frame()).toContain('Nothing to do for this item');
  });
});
