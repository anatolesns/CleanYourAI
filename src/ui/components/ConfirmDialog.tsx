import { basename } from 'node:path';
import { Box, Text } from 'ink';
import type { CleanStep } from '../../actions/clean/index.js';
import type { Ctx } from '../../core/types.js';
import { renderStep } from '../../output/text.js';
import { sanitize, truncateMiddle } from '../format.js';
import { useTerminalWidth } from '../hooks/useTerminalWidth.js';
import { Buttons } from './Buttons.js';

export function ConfirmDialog({ ctx, step, onYes }: { ctx: Ctx; step: CleanStep; onYes: boolean }) {
  const width = useTerminalWidth();
  const lines = renderStep(step, ctx.now(), ctx.settings.quarantineDays);
  return (
    <Box flexDirection="column" width={width}>
      <Text bold> Delete {sanitize(basename(step.item.path))} anyway?</Text>
      {lines.map((line, i) => (
        <Text key={`${i}`} wrap="truncate-end">
          {` ${truncateMiddle(sanitize(line), width - 2)}`}
        </Text>
      ))}
      <Buttons labels={['No', 'Yes']} active={onYes ? 1 : 0} />
      <Text dimColor>{' ←→ choose   enter confirm   esc no'}</Text>
    </Box>
  );
}
