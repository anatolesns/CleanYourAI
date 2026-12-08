import { Box, Text } from 'ink';
import { sanitize, truncate } from '../format.js';
import { useTerminalRows } from '../hooks/useTerminalRows.js';
import { useTerminalWidth } from '../hooks/useTerminalWidth.js';
import type { RunState } from '../state/clean.js';

// title, notice, keys, and one spare line
const CHROME_LINES = 4;

export function ProgressScreen({ run, names }: { run: RunState; names: Map<string, string> }) {
  const width = useTerminalWidth();
  const height = Math.max(1, useTerminalRows() - CHROME_LINES);
  const { plan, progress, notice } = run;
  const current = plan.steps[progress.index]?.item;
  const name = (id: string) => sanitize(names.get(id) ?? id);
  const log = [
    ...progress.done.map((id) => `✓ ${name(id)}`),
    ...progress.aborted.map((a) => `✗ ${name(a.id)}: ${sanitize(a.reason)}`),
  ];
  return (
    <Box flexDirection="column" width={width}>
      <Text bold>
        {` Cleaning ${progress.index + 1}/${plan.steps.length}`}
        {current === undefined ? '' : ` · ${name(current.id)}`}
      </Text>
      {log.slice(-height).map((line, i) => (
        <Text key={`${i}`} wrap="truncate-end">
          {truncate(`   ${line}`, width - 1)}
        </Text>
      ))}
      {notice !== null && (
        <Text color="yellow" wrap="truncate-end">
          {truncate(` ${sanitize(notice)}`, width - 1)}
        </Text>
      )}
      <Text dimColor> esc stop</Text>
    </Box>
  );
}
