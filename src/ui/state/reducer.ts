import type { Group, Item } from '../../core/types.js';
import { isSmall, rowKey, type Row } from './rows.js';

export type Screen =
  | { name: 'main' }
  | { name: 'menu'; id: string }
  // preview, confirmations, progress and summary: the clean flow owns the keyboard
  | { name: 'clean' }
  | { name: 'exit' };

export interface Choice {
  ignoreAge?: boolean;
  keepFiles?: boolean;
}

export interface UiState {
  cursor: number;
  folded: Record<Group, boolean>;
  smallOpen: Record<Group, boolean>;
  selected: Record<string, Choice>;
  showSkipped: boolean;
  screen: Screen;
  // cleans that removed something, so the mascot can rejoice
  cleans: number;
}

export type UiAction =
  | { type: 'up' | 'down' | 'left' | 'right' | 'space' | 'enter' | 'escape' | 'interrupt' }
  // `next` are the rows built from the new items; the reducer's rows are the current ones
  | { type: 'itemsChanged'; items: Item[]; next: Row[] }
  // from the item menu; no `choice` toggles the item like space does
  | { type: 'choose'; item: Item; choice?: Choice }
  | { type: 'closeMenu'; id: string }
  // a clean that ran clears the selection; a cancelled one keeps it
  | { type: 'cleanClosed'; cleaned: boolean };

export function initialUiState(): UiState {
  return {
    cursor: 0,
    // only what is safe to delete now opens at start
    folded: { now: false, soon: true, decide: true, risk: true, keep: true },
    smallOpen: { now: false, soon: false, decide: false, risk: false, keep: false },
    selected: {},
    showSkipped: false,
    screen: { name: 'main' },
    cleans: 0,
  };
}

const canIgnoreAge = (item: Item): boolean =>
  item.blockers?.some((b) => b.remedies.includes('ignore-age')) === true;

const choiceFor = (item: Item): Choice => (canIgnoreAge(item) ? { ignoreAge: true } : {});

const setFold = (state: UiState, group: Group, folded: boolean, cursor = state.cursor) =>
  state.folded[group] === folded && cursor === state.cursor
    ? state
    : { ...state, cursor, folded: { ...state.folded, [group]: folded } };

const setSmall = (state: UiState, group: Group, open: boolean, cursor = state.cursor) =>
  state.smallOpen[group] === open && cursor === state.cursor
    ? state
    : { ...state, cursor, smallOpen: { ...state.smallOpen, [group]: open } };

function fold(state: UiState, row: Row, rows: Row[], folded: boolean): UiState {
  switch (row.kind) {
    case 'group':
      return setFold(state, row.group, folded);
    case 'small':
      return setSmall(state, row.group, !folded);
    case 'item': {
      const group = row.item.group;
      if (!folded || group === undefined) return state;
      const inSmall = isSmall(row.item) && state.smallOpen[group];
      const header = rows.findIndex((r) => rowKey(r) === `${inSmall ? 'small' : 'group'}:${group}`);
      return inSmall ? setSmall(state, group, false, header) : setFold(state, group, true, header);
    }
    case 'command':
      return state;
  }
}

function select(state: UiState, row: Row): UiState {
  if (row.kind === 'item') {
    const { id, group } = row.item;
    if (group === undefined || group === 'keep') return state;
    const { [id]: was, ...rest } = state.selected;
    return { ...state, selected: was ? rest : { ...rest, [id]: choiceFor(row.item) } };
  }
  if (row.kind !== 'group' || (row.group !== 'now' && row.group !== 'soon')) return state;
  const selected = { ...state.selected };
  if (row.items.every((i) => i.id in selected)) for (const i of row.items) delete selected[i.id];
  else for (const i of row.items) selected[i.id] = { ...selected[i.id], ...choiceFor(i) };
  return { ...state, selected };
}

function enter(state: UiState, row: Row): UiState {
  switch (row.kind) {
    case 'item':
      return { ...state, screen: { name: 'menu', id: row.item.id } };
    case 'group':
      return setFold(state, row.group, !row.folded);
    case 'small':
      return setSmall(state, row.group, row.folded);
    case 'command':
      if (row.command === 'show-skipped') return { ...state, showSkipped: !state.showSkipped };
      if (row.command === 'clean' && Object.keys(state.selected).length > 0) {
        return { ...state, screen: { name: 'clean' } };
      }
      return state;
  }
}

// After a scan: drop gone or now-kept items, and an ignored age the item can no longer ignore
function keptSelection(selected: Record<string, Choice>, items: Item[]): Record<string, Choice> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const kept: Record<string, Choice> = {};
  for (const [id, choice] of Object.entries(selected)) {
    const item = byId.get(id);
    if (item === undefined || item.group === undefined || item.group === 'keep') continue;
    const { ignoreAge, ...rest } = choice;
    kept[id] = ignoreAge && canIgnoreAge(item) ? choice : rest;
  }
  return kept;
}

function itemsChanged(state: UiState, items: Item[], next: Row[], rows: Row[]): UiState {
  const index = new Map(next.map((r, i) => [rowKey(r), i]));
  let cursor = 0;
  // with only command rows before (first scan), start at the top
  if (rows.some((r) => r.kind !== 'command')) {
    for (let i = Math.min(state.cursor, rows.length - 1); i >= 0; i -= 1) {
      const found = index.get(rowKey(rows[i]));
      if (found !== undefined) {
        cursor = found;
        break;
      }
    }
  }
  const present = new Set(items.map((i) => i.id));
  const screen: Screen =
    'id' in state.screen && !present.has(state.screen.id) ? { name: 'main' } : state.screen;
  return { ...state, cursor, selected: keptSelection(state.selected, items), screen };
}

function chooseFromMenu(state: UiState, item: Item, choice: Choice | undefined): UiState {
  const screen: Screen = { name: 'main' };
  const back = { ...state, screen };
  if (state.screen.name !== 'menu' || state.screen.id !== item.id) return state;
  if (item.group === undefined || item.group === 'keep') return back;
  const { [item.id]: was, ...rest } = state.selected;
  if (choice === undefined)
    return { ...back, selected: was ? rest : { ...rest, [item.id]: choiceFor(item) } };
  return { ...back, selected: { ...rest, [item.id]: { ...was, ...choice } } };
}

export function reducer(state: UiState, action: UiAction, rows: Row[]): UiState {
  if (action.type === 'itemsChanged') return itemsChanged(state, action.items, action.next, rows);
  if (action.type === 'choose') return chooseFromMenu(state, action.item, action.choice);
  if (action.type === 'closeMenu') {
    return state.screen.name === 'menu' && state.screen.id === action.id
      ? { ...state, screen: { name: 'main' } }
      : state;
  }
  if (action.type === 'cleanClosed') {
    if (state.screen.name !== 'clean') return state;
    return {
      ...state,
      screen: { name: 'main' },
      ...(action.cleaned && { selected: {}, cleans: state.cleans + 1 }),
    };
  }
  // Ctrl-C is a plain escape outside a clean; during one the clean flow handles it
  if (action.type === 'escape' || action.type === 'interrupt') {
    switch (state.screen.name) {
      case 'main':
        return { ...state, screen: { name: 'exit' } };
      case 'clean':
      case 'exit':
        return state;
      case 'menu':
        return { ...state, screen: { name: 'main' } };
    }
  }
  const row = rows[state.cursor];
  if (state.screen.name !== 'main' || row === undefined) return state;
  switch (action.type) {
    case 'up':
      return { ...state, cursor: Math.max(0, state.cursor - 1) };
    case 'down':
      return { ...state, cursor: Math.min(rows.length - 1, state.cursor + 1) };
    case 'left':
      return fold(state, row, rows, true);
    case 'right':
      return fold(state, row, rows, false);
    case 'space':
      return select(state, row);
    case 'enter':
      return enter(state, row);
  }
}
