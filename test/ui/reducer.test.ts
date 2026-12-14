import { describe, expect, it } from 'vitest';
import type { Item } from '../../src/core/types.js';
import {
  initialUiState,
  reducer,
  type UiAction,
  type UiState,
} from '../../src/ui/state/reducer.js';
import { buildRows, rowKey } from '../../src/ui/state/rows.js';
import { item } from './items.js';

const open: UiState = {
  ...initialUiState(),
  folded: { now: false, soon: false, decide: false, risk: false, keep: false },
};

function on(items: Item[], key: string, state: UiState = open) {
  const rows = buildRows(items, state, 0);
  const at = { ...state, cursor: rows.map(rowKey).indexOf(key) };
  return { rows, at, act: (action: UiAction) => reducer(at, action, rows) };
}

const items = [
  item('n1', 'now'),
  item('n2', 'now'),
  item('s1', 'soon'),
  item('r1', 'risk'),
  item('r2', 'risk'),
  item('k1', 'keep'),
];

describe('reducer: moves', () => {
  it('moves the cursor within the rows', () => {
    const { rows, act } = on(items, 'group:now');
    expect(act({ type: 'up' }).cursor).toBe(0);
    expect(act({ type: 'down' }).cursor).toBe(1);
    const last = { ...open, cursor: rows.length - 1 };
    expect(reducer(last, { type: 'down' }, rows).cursor).toBe(rows.length - 1);
  });

  it('folds with left and unfolds with right on a header', () => {
    const { at, rows } = on(items, 'group:risk');
    const folded = reducer(at, { type: 'left' }, rows);
    expect(folded.folded.risk).toBe(true);
    expect(folded.cursor).toBe(at.cursor);
    expect(reducer(folded, { type: 'right' }, rows).folded.risk).toBe(false);
  });

  it('left on an item folds its group and moves to the header', () => {
    const { rows, act } = on(items, 'item:r2');
    const next = act({ type: 'left' });
    expect(next.folded.risk).toBe(true);
    expect(rowKey(rows[next.cursor])).toBe('group:risk');
  });

  it('left and right on a small row close and open it', () => {
    const small = [item('a', 'now', 10)];
    const { act } = on(small, 'small:now');
    expect(act({ type: 'right' }).smallOpen.now).toBe(true);
    const opened = { ...open, smallOpen: { ...open.smallOpen, now: true } };
    const inside = on(small, 'item:a', opened);
    const closed = inside.act({ type: 'left' });
    expect(closed.smallOpen.now).toBe(false);
    expect(rowKey(inside.rows[closed.cursor])).toBe('small:now');
  });
});

describe('reducer: selection', () => {
  it('selects and unselects one item with space', () => {
    const { rows, act } = on(items, 'item:n1');
    const selected = act({ type: 'space' });
    expect(selected.selected).toEqual({ n1: {} });
    expect(reducer(selected, { type: 'space' }, rows).selected).toEqual({});
  });

  it('accepts a risk item one by one but never the risk group', () => {
    expect(on(items, 'item:r1').act({ type: 'space' }).selected).toEqual({ r1: {} });
    expect(on(items, 'group:risk').act({ type: 'space' }).selected).toEqual({});
  });

  it('never selects a keep item or the keep group', () => {
    expect(on(items, 'item:k1').act({ type: 'space' }).selected).toEqual({});
    expect(on(items, 'group:keep').act({ type: 'space' }).selected).toEqual({});
  });

  it('toggles the whole now group, folded or not', () => {
    const { rows, act } = on(items, 'group:now', initialUiState());
    const all = act({ type: 'space' });
    expect(all.selected).toEqual({ n1: {}, n2: {} });
    expect(reducer(all, { type: 'space' }, rows).selected).toEqual({});
  });

  it('selects the soon group with the age ignored', () => {
    expect(on(items, 'group:soon').act({ type: 'space' }).selected).toEqual({
      s1: { ignoreAge: true },
    });
    expect(on(items, 'item:s1').act({ type: 'space' }).selected).toEqual({
      s1: { ignoreAge: true },
    });
  });
});

describe('reducer: enter and escape', () => {
  it('opens the menu of an item', () => {
    expect(on(items, 'item:r1').act({ type: 'enter' }).screen).toEqual({ name: 'menu', id: 'r1' });
  });

  it('toggles a header or a small row', () => {
    expect(on(items, 'group:now').act({ type: 'enter' }).folded.now).toBe(true);
    expect(on([item('a', 'now', 10)], 'small:now').act({ type: 'enter' }).smallOpen.now).toBe(true);
  });

  it('opens the clean flow only when something is selected', () => {
    const { at, rows, act } = on(items, 'command:clean');
    expect(act({ type: 'enter' })).toBe(at);
    const chosen = { ...at, selected: { n1: {} } };
    expect(reducer(chosen, { type: 'enter' }, rows).screen).toEqual({ name: 'clean' });
  });

  it('toggles skipped items and leaves check-all to the caller', () => {
    const rows = buildRows(items, open, 2);
    const skippedAt = { ...open, cursor: rows.map(rowKey).indexOf('command:show-skipped') };
    expect(reducer(skippedAt, { type: 'enter' }, rows).showSkipped).toBe(true);
    const checkAt = { ...open, cursor: rows.map(rowKey).indexOf('command:check-all') };
    expect(reducer(checkAt, { type: 'enter' }, rows)).toBe(checkAt);
  });

  it('escape quits from main and goes back from the menu', () => {
    const { at, act } = on(items, 'item:n1');
    expect(act({ type: 'escape' }).screen).toEqual({ name: 'exit' });
    const menu: UiState = { ...at, screen: { name: 'menu', id: 'n1' } };
    expect(reducer(menu, { type: 'escape' }, []).screen).toEqual({ name: 'main' });
  });

  it('ignores list keys outside the main screen', () => {
    const { at, rows } = on(items, 'item:n1');
    const menu: UiState = { ...at, screen: { name: 'menu', id: 'n1' } };
    expect(reducer(menu, { type: 'space' }, rows)).toBe(menu);
    expect(reducer(menu, { type: 'down' }, rows)).toBe(menu);
  });
});

describe('reducer: itemsChanged', () => {
  it('keeps the cursor on the same id when the item changes group', () => {
    const { at, rows } = on(items, 'item:s1');
    const moved = items.map((i) => (i.id === 's1' ? item('s1', 'risk') : i));
    const next = buildRows(moved, at, 0);
    const after = reducer(
      { ...at, selected: { s1: { ignoreAge: true }, n1: {} } },
      { type: 'itemsChanged', items: moved, next },
      rows,
    );
    expect(rowKey(next[after.cursor])).toBe('item:s1');
    // risk has no ignore-age remedy: the age is no longer ignored
    expect(after.selected).toEqual({ s1: {}, n1: {} });
  });

  it('moves to the nearest previous row and drops vanished ids', () => {
    const { at, rows } = on(items, 'item:r2');
    const left = items.filter((i) => i.id !== 'r2' && i.id !== 'n2');
    const next = buildRows(left, at, 0);
    const after = reducer(
      { ...at, selected: { r2: {}, n2: {}, n1: {} } },
      { type: 'itemsChanged', items: left, next },
      rows,
    );
    expect(rowKey(next[after.cursor])).toBe('item:r1');
    expect(after.selected).toEqual({ n1: {} });
  });

  it('falls back to the first row when nothing before remains', () => {
    const { at, rows } = on(items, 'group:now');
    const left = items.filter((i) => i.group !== 'now');
    const next = buildRows(left, at, 0);
    const after = reducer(at, { type: 'itemsChanged', items: left, next }, rows);
    expect(after.cursor).toBe(0);
  });

  it('puts the cursor on the first row after the first scan', () => {
    const rows = buildRows([], open, 0);
    const next = buildRows(items, open, 0);
    const after = reducer(open, { type: 'itemsChanged', items, next }, rows);
    expect(rowKey(next[after.cursor])).toBe('group:now');
  });

  it('drops a selected item that became keep', () => {
    const { at, rows } = on(items, 'group:now');
    const moved = items.map((i) => (i.id === 'r1' ? item('r1', 'keep') : i));
    const after = reducer(
      { ...at, selected: { r1: {}, n1: {} } },
      { type: 'itemsChanged', items: moved, next: buildRows(moved, at, 0) },
      rows,
    );
    expect(after.selected).toEqual({ n1: {} });
  });

  it('keeps the ignored age while the item can still ignore it', () => {
    const { at, rows } = on(items, 'group:now');
    const after = reducer(
      { ...at, selected: { s1: { ignoreAge: true, keepFiles: true } } },
      { type: 'itemsChanged', items, next: rows },
      rows,
    );
    expect(after.selected).toEqual({ s1: { ignoreAge: true, keepFiles: true } });
  });
});

describe('reducer: interrupt and back', () => {
  it('treats Ctrl-C like escape outside a clean', () => {
    const { at, act } = on(items, 'item:n1');
    expect(act({ type: 'interrupt' }).screen).toEqual({ name: 'exit' });
    const menu: UiState = { ...at, screen: { name: 'menu', id: 'n1' } };
    expect(reducer(menu, { type: 'interrupt' }, []).screen).toEqual({ name: 'main' });
    const clean: UiState = { ...at, screen: { name: 'clean' } };
    expect(reducer(clean, { type: 'interrupt' }, [])).toBe(clean);
    expect(reducer(clean, { type: 'escape' }, [])).toBe(clean);
  });

  it('closing the clean flow keeps the selection unless something was cleaned', () => {
    const { at } = on(items, 'item:n1');
    const clean: UiState = { ...at, selected: { n1: {} }, screen: { name: 'clean' } };
    const cancelled = reducer(clean, { type: 'cleanClosed', cleaned: false }, []);
    expect(cancelled).toMatchObject({ screen: { name: 'main' }, selected: { n1: {} } });
    expect(cancelled.cursor).toBe(at.cursor);
    const cleaned = reducer(clean, { type: 'cleanClosed', cleaned: true }, []);
    expect(cleaned).toMatchObject({ screen: { name: 'main' }, selected: {} });
    expect([cancelled.cleans, cleaned.cleans]).toEqual([clean.cleans, clean.cleans + 1]);
    expect(reducer(at, { type: 'cleanClosed', cleaned: true }, [])).toBe(at);
  });

  it('selects with the age ignored only items whose blockers allow it', () => {
    const stale = { ...item('d1', 'decide'), blockers: items[2]?.blockers };
    const { act } = on([stale], 'item:d1');
    expect(act({ type: 'space' }).selected).toEqual({ d1: { ignoreAge: true } });
  });

  describe('item menu', () => {
    const inMenu = (id: string, selected: UiState['selected'] = {}): UiState => ({
      ...open,
      selected,
      screen: { name: 'menu', id },
    });
    const soon = items[2] ?? item('s1', 'soon');

    it('toggles the item and returns to the main screen', () => {
      const chosen = reducer(inMenu('s1'), { type: 'choose', item: soon }, []);
      expect(chosen.selected).toEqual({ s1: { ignoreAge: true } });
      expect(chosen.screen).toEqual({ name: 'main' });
      const undone = reducer(inMenu('s1', chosen.selected), { type: 'choose', item: soon }, []);
      expect(undone.selected).toEqual({});
    });

    it('merges a choice flag with the existing ones', () => {
      const state = inMenu('s1', { s1: { ignoreAge: true } });
      const chosen = reducer(
        state,
        { type: 'choose', item: soon, choice: { keepFiles: true } },
        [],
      );
      expect(chosen.selected).toEqual({ s1: { ignoreAge: true, keepFiles: true } });
    });

    it('never selects a keep item and ignores stale menu actions', () => {
      const kept = items[5] ?? item('k1', 'keep');
      expect(reducer(inMenu('k1'), { type: 'choose', item: kept }, []).selected).toEqual({});
      expect(reducer(open, { type: 'closeMenu', id: 's1' }, [])).toBe(open);
      expect(reducer(inMenu('s2'), { type: 'closeMenu', id: 's1' }, []).screen.name).toBe('menu');
      expect(reducer(inMenu('s1'), { type: 'closeMenu', id: 's1' }, []).screen.name).toBe('main');
    });
  });
});

describe('initialUiState', () => {
  it('opens only the safe to delete group', () => {
    expect(initialUiState().folded).toEqual({
      now: false,
      soon: true,
      decide: true,
      risk: true,
      keep: true,
    });
  });
});
