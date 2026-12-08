import { Text } from 'ink';
import { formatBytes } from '../../output/text.js';
import { truncate } from '../format.js';
import type { Row } from '../state/rows.js';

export function SmallItemsRow({
  row,
  active,
  width,
}: {
  row: Extract<Row, { kind: 'small' }>;
  active: boolean;
  width: number;
}) {
  const words = row.items.every((i) => i.kind === 'claude-aged') ? 'Claude files' : 'items';
  const line = `${active ? '>' : ' '}   ${row.folded ? '+' : '-'} ${row.count} small ${words} · ${formatBytes(row.bytes)}`;
  return (
    <Text wrap="truncate-end" dimColor>
      {truncate(line, width)}
    </Text>
  );
}
