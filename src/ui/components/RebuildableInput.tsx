import { Box, Text } from 'ink';
import { rebuildableWarning } from '../../core/rebuildable.js';
import { sanitize } from '../format.js';

export function RebuildableInput({ value, error }: { value: string; error: string | null }) {
  const warning = rebuildableWarning(value);
  return (
    <Box flexDirection="column">
      <Text> Pattern: {sanitize(value)}▌</Text>
      <Text dimColor> The pattern applies to all repositories</Text>
      {warning !== null && <Text color="yellow"> {sanitize(warning)}</Text>}
      {error !== null && <Text color="red"> {sanitize(error)}</Text>}
    </Box>
  );
}
