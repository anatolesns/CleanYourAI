import type { Group } from '../../core/types.js';
import { isSmall, rowKey, type Row } from './rows.js';

export type Screen =
  | { name: 'main' }
  | { name: 'menu'; id: string }
  | { name: 'preview' }
  | { name: 'confirm'; id: string }
  | { name: 'progress' }
  | { name: 'summary' }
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
}

export type UiAction =
  | { type: 'up' | 'down' | 'left' | 'right' | 'space' | 'enter' | 'escape' }
  // `next` are the rows built from the new items; the reducer's rows are the current ones
  | { type: 'itemsChanged'; ids: string[]; next: Row[] };

export function initialUiState(): UiState {
  return {
    cursor: 0,
    folded: { now: true, soon: false, decide: true, risk: true, keep: true },
    smallOpen: { now: false, soon: false, decide: false, risk: false, keep: false },
    selected: {},
    showSkipped: false,
    screen: { name: 'main' },
  };
}

const choiceFor = (group: Group): Choice => (group === 'soon' ? { ignoreAge: true } : {});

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
    return { ...state, selected: was ? rest : { ...rest, [id]: choiceFor(group) } };
  }
  if (row.kind !== 'group' || (row.group !== 'now' && row.group !== 'soon')) return state;
  const selected = { ...state.selected };
  if (row.ids.every((id) => id in selected)) for (const id of row.ids) delete selected[id];
  else for (const id of row.ids) selected[id] = { ...selected[id], ...choiceFor(row.group) };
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
        return { ...state, screen: { name: 'preview' } };
      }
      return state;
  }
}

function itemsChanged(state: UiState, ids: string[], next: Row[], rows: Row[]): UiState {
  const present = new Set(ids);
  const selected = Object.fromEntries(
    Object.entries(state.selected).filter(([id]) => present.has(id)),
  );
  const index = new Map(next.map((r, i) => [rowKey(r), i]));
  let cursor = 0;
  for (let i = Math.min(state.cursor, rows.length - 1); i >= 0; i -= 1) {
    const found = index.get(rowKey(rows[i]));
    if (found !== undefined) {
      cursor = found;
      break;
    }
  }
  const screen: Screen =
    'id' in state.screen && !present.has(state.screen.id) ? { name: 'main' } : state.screen;
  return { ...state, cursor, selected, screen };
}

export function reducer(state: UiState, action: UiAction, rows: Row[]): UiState {
  if (action.type === 'itemsChanged') return itemsChanged(state, action.ids, action.next, rows);
  if (action.type === 'escape') {
    if (state.screen.name === 'main') return { ...state, screen: { name: 'exit' } };
    if (state.screen.name === 'progress' || state.screen.name === 'exit') return state;
    return { ...state, screen: { name: 'main' } };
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
