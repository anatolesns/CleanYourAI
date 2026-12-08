import { Box, Text } from 'ink';
import type { CleanResult } from '../../actions/clean/index.js';
import { formatBytes } from '../../output/text.js';
import { sanitize, truncate } from '../format.js';
import { useTerminalRows } from '../hooks/useTerminalRows.js';
import { useTerminalWidth } from '../hooks/useTerminalWidth.js';

// title, totals, "+N more", keys, and one spare line
const CHROME_LINES = 5;

export function SummaryScreen({
  result,
  interrupted,
  names,
}: {
  result: CleanResult;
  interrupted: boolean;
  names: Map<string, string>;
}) {
  const width = useTerminalWidth();
  const height = Math.max(1, useTerminalRows() - CHROME_LINES);
  const name = (id: string) => sanitize(names.get(id) ?? id);
  const lines = [
    ...result.done.map((id) => `✓ ${name(id)}`),
    ...result.aborted.map((a) => `✗ ${name(a.id)}: ${sanitize(a.reason)}`),
    ...result.warnings.map((w) => `! ${name(w.id)}: ${sanitize(w.reason)}`),
  ];
  const hidden = lines.length - height;
  return (
    <Box flexDirection="column" width={width}>
      <Text bold>{interrupted ? ' Clean interrupted' : ' Clean finished'}</Text>
      <Text>
        {` ${result.done.length} done · freed ${formatBytes(result.freedBytes)} · moved to quarantine ${formatBytes(result.quarantinedBytes)}`}
      </Text>
      {lines.slice(0, hidden > 0 ? height - 1 : height).map((line, i) => (
        <Text key={`${i}`} wrap="truncate-end">
          {truncate(`   ${line}`, width - 1)}
        </Text>
      ))}
      {hidden > 0 && <Text dimColor>{`   +${hidden + 1} more`}</Text>}
      <Text dimColor> enter or esc: back</Text>
    </Box>
  );
}
