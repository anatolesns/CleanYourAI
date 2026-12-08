import { Box, Text } from 'ink';
import { sanitize } from '../format.js';

export function InfoView({ text }: { text: string }) {
  return (
    <Box flexDirection="column">
      {text.split('\n').map((line, i) => (
        <Text key={`${i}:${line}`}> {sanitize(line)}</Text>
      ))}
    </Box>
  );
}
