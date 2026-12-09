import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import type { Item } from '../../core/types.js';
import { kindText } from '../../output/describe.js';
import { formatBytes } from '../../output/text.js';
import { itemTitle, sanitize, truncate, truncateMiddle } from '../format.js';

export const DETAIL_LINES = 6;
const MAX_BLOCKERS = DETAIL_LINES - 3;

export function DetailPanel({ item, width }: { item: Item | null; width: number }) {
  const rule = '─'.repeat(Math.max(0, width - 2));
  const blockers = item?.blockers ?? [];
  const shown = blockers.length > MAX_BLOCKERS ? MAX_BLOCKERS - 1 : blockers.length;
  const size = formatBytes(item?.sizeBytes ?? 0);
  const name = item === null ? '' : itemTitle(item);
  const room = Math.max(10, width - stringWidth(name) - size.length - 8);
  return (
    <Box flexDirection="column" height={DETAIL_LINES}>
      <Text dimColor>{rule}</Text>
      {item !== null && (
        <>
          <Text wrap="truncate-end">
            {truncate(` ${name}   ${truncateMiddle(sanitize(item.path), room)}   ${size}`, width)}
          </Text>
          <Text wrap="truncate-end" dimColor>
            {truncate(`   ${sanitize(kindText(item))}`, width)}
          </Text>
          {blockers.slice(0, shown).map((b, i) => (
            <Text key={`${i}:${b.check}`} wrap="truncate-end">
              {truncate(`   ${b.status === 'fail' ? '✗' : '?'} ${sanitize(b.text)}`, width)}
            </Text>
          ))}
          {blockers.length > shown && <Text dimColor> +{blockers.length - shown} more</Text>}
        </>
      )}
    </Box>
  );
}
