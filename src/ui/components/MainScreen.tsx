import { Box, Text } from 'ink';
import { Fragment, useMemo, type ReactNode } from 'react';
import { formatBytes } from '../../output/text.js';
import { selectionTotals, truncate } from '../format.js';
import { useFits } from '../hooks/useFits.js';
import type { Scan } from '../hooks/useScan.js';
import { useViewport } from '../hooks/useViewport.js';
import { BIG_WIDTH, drawMascot, type Pose } from '../mascot.js';
import type { UiState } from '../state/reducer.js';
import { rowKey, type Row } from '../state/rows.js';
import { DETAIL_LINES, DetailPanel } from './DetailPanel.js';
import { Footer } from './Footer.js';
import { MascotLine } from './MascotLine.js';
import { NarrowNotice } from './NarrowNotice.js';
import { RowLine } from './RowLine.js';
import { ScanStatus } from './ScanStatus.js';
import { Splash } from './Splash.js';

// header, footer rule + selection + keys, and one spare line so Ink never clears the screen
const CHROME_LINES = 1 + 3 + 1;

export function MainScreen({
  scan,
  state,
  rows,
  pose,
}: {
  scan: Pick<Scan, 'status' | 'items' | 'skipped' | 'progress' | 'error'>;
  state: UiState;
  rows: Row[];
  pose: Pose;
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
  if (scan.status === 'loading' && scan.items.length === 0) {
    return <Splash scan={scan} columns={columns} rows={termRows} mascot={drawMascot(pose)} />;
  }

  // every line above the detail rule; the robot's body takes the right end of the last ones
  const lines: { key: string; render: (width: number) => ReactNode }[] = [
    {
      key: 'title',
      render: (width) => (
        <Text bold wrap="truncate-end">
          {truncate(` CleanYourAI — ${formatBytes(total)} found`, width)}
        </Text>
      ),
    },
    ...(statusLines === 0
      ? []
      : [
          {
            key: 'status',
            render: (width: number) => (
              <ScanStatus
                loading={scan.status === 'loading'}
                progress={progress}
                error={error}
                width={width}
              />
            ),
          },
        ]),
    ...Array.from({ length: height }, (_, i) => {
      const row = rows[start + i];
      return row === undefined
        ? { key: `blank:${i}`, render: () => <Text> </Text> }
        : {
            key: rowKey(row),
            render: (width: number) => (
              <RowLine
                row={row}
                active={start + i === state.cursor}
                selected={state.selected}
                selection={selection}
                skipped={scan.skipped}
                showSkipped={state.showSkipped}
                width={width}
              />
            ),
          };
    }),
  ];
  const mascot = drawMascot(pose);
  const body = mascot.slice(0, -1);
  const first = lines.length - body.length;
  const beside = columns - 2 - BIG_WIDTH;
  const current = rows[state.cursor];
  return (
    <Box flexDirection="column" width={columns}>
      {lines.map((line, i) => {
        const part = body[i - first];
        return part === undefined ? (
          <Fragment key={line.key}>{line.render(columns - 1)}</Fragment>
        ) : (
          <Box key={line.key}>
            <Box width={beside}>{line.render(beside)}</Box>
            <MascotLine line={part} />
          </Box>
        );
      })}
      <DetailPanel
        item={current?.kind === 'item' ? current.item : null}
        width={columns}
        ruleEnd={(mascot.at(-1) ?? '').replaceAll(' ', '─')}
      />
      <Footer selection={selection} width={columns} />
    </Box>
  );
}
