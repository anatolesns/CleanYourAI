import { Box, Text } from 'ink';
import { useMemo } from 'react';
import { formatBytes } from '../../output/text.js';
import { selectionTotals } from '../format.js';
import { useFits } from '../hooks/useFits.js';
import { useViewport } from '../hooks/useViewport.js';
import type { Scan } from '../hooks/useScan.js';
import type { UiState } from '../state/reducer.js';
import { rowKey, type Row } from '../state/rows.js';
import { DETAIL_LINES, DetailPanel } from './DetailPanel.js';
import { Footer } from './Footer.js';
import { NarrowNotice } from './NarrowNotice.js';
import { RowLine } from './RowLine.js';
import { ScanStatus } from './ScanStatus.js';

// header, footer rule + selection + keys, and one spare line so Ink never clears the screen
const CHROME_LINES = 1 + 3 + 1;

export function MainScreen({
  scan,
  state,
  rows,
}: {
  scan: Pick<Scan, 'status' | 'items' | 'skipped' | 'progress' | 'error'>;
  state: UiState;
  rows: Row[];
}) {
  const { columns, rows: termRows, fits, narrow } = useFits();
  const { progress, error } = scan;
  // the status line takes a row only while there is something to say
  const statusLines = error !== null || progress !== null || scan.status === 'loading' ? 1 : 0;
  const height = Math.max(1, termRows - CHROME_LINES - statusLines - DETAIL_LINES);
  const start = useViewport(state.cursor, rows.length, height);
  const selection = useMemo(
    () => selectionTotals(scan.items, state.selected),
    [scan.items, state.selected],
  );
  const total = useMemo(() => scan.items.reduce((n, i) => n + i.sizeBytes, 0), [scan.items]);
  if (!fits) {
    return <NarrowNotice narrow={narrow} />;
  }

  const current = rows[state.cursor];
  return (
    <Box flexDirection="column" width={columns}>
      <Text bold> CleanYourAI — {formatBytes(total)} found</Text>
      <ScanStatus
        loading={scan.status === 'loading'}
        progress={progress}
        error={error}
        width={columns - 1}
      />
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
