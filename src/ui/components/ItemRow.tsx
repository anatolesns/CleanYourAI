import { Text } from 'ink';
import stringWidth from 'string-width';
import type { Item } from '../../core/types.js';
import { kindLabel, LABEL_WIDTH } from '../../output/describe.js';
import { formatBytes } from '../../output/text.js';
import { daysLeft, itemName, NAME_WIDTH, sanitize, truncate } from '../format.js';
import type { Choice } from '../state/reducer.js';

const pad = (text: string, width: number): string =>
  text + ' '.repeat(Math.max(0, width - stringWidth(text)));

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
  const reason = item.blockers?.[0]?.text;
  // soon: the age part of the idle reason, then the wait left
  const why =
    days === null
      ? reason
      : `${reason?.replace(/;.*$/, '') ?? 'used recently'} · safe in ${days} d`;
  const box = item.group === 'keep' ? '   ' : choice === undefined ? '[ ]' : '[x]';
  const notes = [choice?.ignoreAge && '(age ignored)', choice?.keepFiles && '(keeps files)'];
  const head = `${active ? '>' : ' '}   ${box} ${pad(kindLabel(item), LABEL_WIDTH)} ${pad(itemName(item), NAME_WIDTH)}`;
  // the selection notes come before the reason, which is the part a narrow row cuts
  const size = [
    formatBytes(item.sizeBytes).padStart(7),
    ...notes.filter((n) => n !== undefined && n !== false),
  ].join(' ');
  const line = `${head} ${[size, why].filter((p) => p !== undefined).join(' · ')}`;
  return (
    <Text wrap="truncate-end" dimColor={item.group === 'keep'}>
      {truncate(sanitize(line), width)}
    </Text>
  );
}
