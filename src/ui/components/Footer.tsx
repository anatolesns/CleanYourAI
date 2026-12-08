import { Box, Text } from 'ink';
import { selectionText } from '../format.js';

export function Footer({
  selection,
  width,
}: {
  selection: { count: number; bytes: number };
  width: number;
}) {
  return (
    <Box flexDirection="column">
      <Text dimColor>{'─'.repeat(Math.max(0, width - 2))}</Text>
      <Text> Selected: {selectionText(selection)}</Text>
      <Text dimColor>{' ↑↓ move   ←→ fold   space select   enter actions   esc quit'}</Text>
    </Box>
  );
}
