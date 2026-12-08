import { useApp, useInput } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Item } from '../../core/types.js';
import { keyAction } from '../state/keys.js';
import { initialUiState, reducer, type UiAction } from '../state/reducer.js';
import { buildRows, rowKey } from '../state/rows.js';

// Navigation state of the main list, driven by the keyboard.
export function useUi(
  items: Item[],
  skipped: number,
  onCheckAll: () => void,
  onShowSkipped?: (show: boolean) => void,
) {
  const [state, setState] = useState(initialUiState);
  const { folded, smallOpen } = state;
  const rows = useMemo(
    () => buildRows(items, { folded, smallOpen }, skipped),
    [items, folded, smallOpen, skipped],
  );
  const shown = useRef(rows);
  const { exit } = useApp();

  useEffect(() => {
    setState((s) => reducer(s, { type: 'itemsChanged', items, next: rows }, shown.current));
    // rows follow items here; folding alone must not re-anchor the cursor
  }, [items]);

  const { showSkipped } = state;
  const reported = useRef(showSkipped);
  useEffect(() => {
    if (reported.current === showSkipped) return;
    reported.current = showSkipped;
    onShowSkipped?.(showSkipped);
  }, [showSkipped, onShowSkipped]);

  useEffect(() => {
    shown.current = rows;
  });

  useEffect(() => {
    if (state.screen.name === 'exit') exit();
  }, [state.screen, exit]);

  // the item menu reads its own keys, including Escape for its sub-views
  useInput(
    (input, key) => {
      const action = keyAction(input, key);
      if (action === null) return;
      const row = rows[state.cursor];
      if (
        action.type === 'enter' &&
        state.screen.name === 'main' &&
        row !== undefined &&
        rowKey(row) === 'command:check-all'
      ) {
        onCheckAll();
      }
      setState((s) => reducer(s, action, rows));
    },
    { isActive: state.screen.name !== 'menu' },
  );

  const dispatch = (action: UiAction) => setState((s) => reducer(s, action, rows));
  return { state, rows, dispatch };
}
