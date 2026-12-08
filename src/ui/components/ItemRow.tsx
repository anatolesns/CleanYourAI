import { basename } from 'node:path';
import { Text } from 'ink';
import type { Item } from '../../core/types.js';
import { formatBytes } from '../../output/text.js';
import { daysLeft, sanitize, truncate } from '../format.js';
import type { Choice } from '../state/reducer.js';

export function ItemRow({
  item,
  active,
  choice,
  width,
}: {
  item: Item;
  active: boolean;
  choice: Choice | undefined;
  width: number;
}) {
  const days = item.group === 'soon' ? daysLeft([item]) : null;
  const why = days === null ? item.blockers?.[0]?.text : `in ${days} d`;
  const box = item.group === 'keep' ? '   ' : choice === undefined ? '[ ]' : '[x]';
  const notes = [choice?.ignoreAge && '(age ignored)', choice?.keepFiles && '(keeps files)'];
  const parts = [
    `${active ? '>' : ' '}   ${box} ${basename(item.path)}`,
    formatBytes(item.sizeBytes),
    why,
  ].filter((p) => p !== undefined);
  const line = [parts.join(' · '), ...notes.filter((n) => n !== undefined && n !== false)].join(
    ' ',
  );
  return (
    <Text wrap="truncate-end" dimColor={item.group === 'keep'}>
      {truncate(sanitize(line), width)}
    </Text>
  );
}
