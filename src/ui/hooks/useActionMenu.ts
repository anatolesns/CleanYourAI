import { useInput } from 'ink';
import { useRef, useState } from 'react';
import { validateRebuildable } from '../../core/rebuildable.js';
import type { Item } from '../../core/types.js';
import { keyAction } from '../state/keys.js';
import type { MenuEntry } from '../state/menu.js';
import type { UiAction } from '../state/reducer.js';

export type MenuView =
  | { name: 'list' }
  | { name: 'checking' }
  | { name: 'input'; value: string; error: string | null }
  | { name: 'info'; text: string };

interface Actions {
  checkOnline(id: string): Promise<void>;
  markRebuildable(id: string, pattern: string): Promise<string | null>;
}

// Cursor and sub-view of the item menu; it owns the keyboard while the menu is open.
export function useActionMenu(
  item: Item,
  entries: MenuEntry[],
  actions: Actions,
  dispatch: (action: UiAction) => void,
  // while the terminal is too small only Escape and Ctrl-C act
  limited = false,
) {
  const [cursor, setCursor] = useState(0);
  const [view, setView] = useState<MenuView>({ name: 'list' });
  // set when the user leaves during a check, so its late end closes nothing
  const left = useRef(false);
  const close = () => dispatch({ type: 'closeMenu', id: item.id });

  const submit = async (pattern: string) => {
    const invalid = validateRebuildable(pattern);
    if (invalid !== null) return setView({ name: 'input', value: pattern, error: invalid });
    const failed = await actions.markRebuildable(item.id, pattern);
    if (failed === null) return close();
    return setView({ name: 'input', value: pattern, error: failed });
  };

  const run = (entry: MenuEntry) => {
    switch (entry.kind) {
      case 'select':
        return dispatch({ type: 'choose', item });
      case 'choose':
        return dispatch({ type: 'choose', item, choice: entry.choice });
      case 'check-online':
        setView({ name: 'checking' });
        return void actions.checkOnline(item.id).then(() => {
          if (!left.current) close();
        });
      case 'mark':
        return setView({ name: 'input', value: entry.pattern, error: null });
      case 'info':
        return setView({ name: 'info', text: entry.text });
    }
  };

  useInput((input, key) => {
    const action = keyAction(input, key);
    if (view.name === 'checking') {
      if (action?.type === 'escape' || action?.type === 'interrupt') {
        left.current = true;
        dispatch(action);
      }
      return;
    }
    if (limited && action?.type !== 'escape' && action?.type !== 'interrupt') return;
    if (view.name === 'input') {
      if (action?.type === 'escape' || action?.type === 'interrupt') setView({ name: 'list' });
      else if (action?.type === 'enter') void submit(view.value);
      else if (key.backspace || key.delete) {
        setView({ name: 'input', value: view.value.slice(0, -1), error: null });
      } else if (input !== '' && !key.ctrl && !key.meta) {
        setView({ name: 'input', value: view.value + input, error: null });
      }
      return;
    }
    if (view.name === 'info') {
      if (action?.type === 'escape' || action?.type === 'interrupt' || action?.type === 'enter') {
        setView({ name: 'list' });
      }
      return;
    }
    if (action?.type === 'up') setCursor((c) => Math.max(0, c - 1));
    else if (action?.type === 'down') setCursor((c) => Math.min(entries.length - 1, c + 1));
    else if (action?.type === 'escape' || action?.type === 'interrupt') dispatch(action);
    else if (action?.type === 'enter') {
      const entry = entries[cursor];
      if (entry !== undefined) run(entry);
    }
  });

  return { cursor: Math.min(cursor, Math.max(0, entries.length - 1)), view };
}
