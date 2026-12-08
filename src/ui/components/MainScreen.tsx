import { Box, Text } from 'ink';
import { useMemo } from 'react';
import { formatBytes } from '../../output/text.js';
import { selectionTotals, sanitize, truncate } from '../format.js';
import { useTerminalRows } from '../hooks/useTerminalRows.js';
import { useTerminalWidth } from '../hooks/useTerminalWidth.js';
import { useViewport } from '../hooks/useViewport.js';
import type { Scan } from '../hooks/useScan.js';
import type { UiState } from '../state/reducer.js';
import { rowKey, type Row } from '../state/rows.js';
import { DETAIL_LINES, DetailPanel } from './DetailPanel.js';
import { Footer } from './Footer.js';
import { NarrowNotice } from './NarrowNotice.js';
import { RowLine } from './RowLine.js';

// header, footer rule + selection + keys, and one spare line so Ink never clears the screen
const CHROME_LINES = 1 + 3 + 1;
const MIN_COLUMNS = 80;
const MIN_ROWS = 16;

export function MainScreen({
  scan,
  state,
  rows,
}: {
  scan: Pick<Scan, 'status' | 'items' | 'skipped' | 'progress' | 'error'>;
  state: UiState;
  rows: Row[];
}) {
  const columns = useTerminalWidth();
  const termRows = useTerminalRows();
  const height = Math.max(1, termRows - CHROME_LINES - DETAIL_LINES);
  const start = useViewport(state.cursor, rows.length, height);
  const selection = useMemo(
    () => selectionTotals(scan.items, state.selected),
    [scan.items, state.selected],
  );
  const total = useMemo(() => scan.items.reduce((n, i) => n + i.sizeBytes, 0), [scan.items]);
  if (columns < MIN_COLUMNS || termRows < MIN_ROWS) {
    return <NarrowNotice narrow={columns < MIN_COLUMNS} />;
  }

  const { progress, error } = scan;
  const status =
    error !== null
      ? sanitize(error)
      : progress !== null
        ? `checking remotes… (${progress.done}/${progress.total})`
        : scan.status === 'loading'
          ? 'scanning…'
          : '';
  const current = rows[state.cursor];
  return (
    <Box flexDirection="column" width={columns}>
      <Box justifyContent="space-between">
        <Text bold> CleanYourAI — {formatBytes(total)} found</Text>
        <Text dimColor>{truncate(status, columns - 40)} </Text>
      </Box>
      <Box flexDirection="column" height={height}>
        {rows.slice(start, start + height).map((row, i) => (
          <RowLine
            key={rowKey(row)}
            row={row}
            active={start + i === state.cursor}
            selected={state.selected}
            selection={selection}
            skipped={scan.skipped}
            showSkipped={state.showSkipped}
            width={columns - 1}
          />
        ))}
      </Box>
      <DetailPanel item={current?.kind === 'item' ? current.item : null} width={columns} />
      <Footer selection={selection} width={columns} />
    </Box>
  );
}
