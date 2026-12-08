import { Text } from 'ink';
import { formatBytes } from '../../output/text.js';
import { groupLabel, plural, truncate } from '../format.js';
import type { Row } from '../state/rows.js';

const COLORS = { now: 'green', soon: 'yellow', decide: 'yellow', risk: 'red', keep: 'cyan' };

export function GroupHeader({
  row,
  active,
  width,
}: {
  row: Extract<Row, { kind: 'group' }>;
  active: boolean;
  width: number;
}) {
  const fold = row.folded ? `▸ ${plural(row.count, 'item')}` : '';
  const line = `${active ? '>' : ' '} ${groupLabel(row.group, row.items).padEnd(18)} ${formatBytes(row.bytes).padStart(8)}   ${fold}`;
  return (
    <Text color={COLORS[row.group]} wrap="truncate-end">
      {truncate(line.trimEnd(), width)}
    </Text>
  );
}
