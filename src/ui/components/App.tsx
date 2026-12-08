import { Box, Text } from 'ink';
import type { Ctx } from '../../core/types.js';
import { useScan } from '../hooks/useScan.js';
import { useUi } from '../hooks/useUi.js';
import { rowKey, type Row } from '../state/rows.js';

function label(row: Row): string {
  switch (row.kind) {
    case 'group':
      return `${row.folded ? '+' : '-'} ${row.group} (${row.count})`;
    case 'item':
      return `    ${row.item.id}`;
    case 'small':
      return `    + ${row.count} small items`;
    case 'command':
      return `  > ${row.command}`;
  }
}

export function App({ ctx }: { ctx: Ctx }) {
  const scan = useScan(ctx);
  const { state, rows } = useUi(scan.items, scan.skipped, () => scan.refresh());
  const { progress } = scan;
  return (
    <Box flexDirection="column">
      <Text>
        CleanYourAI
        {scan.status === 'loading' && ' - scanning...'}
        {progress !== null && ` - checking remotes... (${progress.done}/${progress.total})`}
        {scan.error !== null && ` - ${scan.error}`}
      </Text>
      {rows.map((row, i) => (
        <Text key={rowKey(row)} inverse={i === state.cursor}>
          {label(row)}
        </Text>
      ))}
      {state.screen.name !== 'main' && <Text>screen: {state.screen.name}</Text>}
    </Box>
  );
}
