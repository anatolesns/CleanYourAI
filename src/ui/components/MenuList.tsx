import { Text } from 'ink';
import type { MenuEntry } from '../state/menu.js';
import { truncate } from '../format.js';

export function MenuList({
  entries,
  cursor,
  width,
}: {
  entries: MenuEntry[];
  cursor: number;
  width: number;
}) {
  if (entries.length === 0) return <Text dimColor> Nothing to do for this item</Text>;
  return (
    <>
      {entries.map((entry, i) => (
        <Text key={entry.label} wrap="truncate-end">
          {truncate(`  ${i === cursor ? '>' : ' '} ${entry.label}`, width)}
        </Text>
      ))}
    </>
  );
}
