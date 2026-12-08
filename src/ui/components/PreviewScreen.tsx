import { Box, Text } from 'ink';
import { useMemo } from 'react';
import { planTotals, type CleanPlan } from '../../actions/clean/index.js';
import type { Ctx } from '../../core/types.js';
import { formatBytes, renderStep } from '../../output/text.js';
import { plural, sanitize, truncateMiddle } from '../format.js';
import { useScroll } from '../hooks/useScroll.js';
import { useTerminalRows } from '../hooks/useTerminalRows.js';
import { useTerminalWidth } from '../hooks/useTerminalWidth.js';
import { Buttons } from './Buttons.js';

// title, totals, buttons, keys, and one spare line so Ink never clears the screen
const CHROME_LINES = 5;

export function PreviewScreen({
  ctx,
  plan,
  onDelete,
  names,
}: {
  ctx: Ctx;
  plan: CleanPlan;
  onDelete: boolean;
  names: Map<string, string>;
}) {
  const width = useTerminalWidth();
  const height = Math.max(1, useTerminalRows() - CHROME_LINES);
  const lines = useMemo(() => {
    const now = ctx.now();
    const steps = plan.steps.flatMap((s) => renderStep(s, now, ctx.settings.quarantineDays));
    const refused = plan.refused.map((r) => `  ${names.get(r.id) ?? r.id}: ${r.reason}`);
    return [...steps, ...(refused.length > 0 ? ['Refused:', ...refused] : [])].map((line) =>
      truncateMiddle(sanitize(line), width - 2),
    );
  }, [ctx, plan, names, width]);
  const start = useScroll(lines.length, height);
  const count = plan.steps.length;
  const totals = planTotals(plan);
  const scrolls = lines.length > height;
  return (
    <Box flexDirection="column" width={width}>
      <Text bold>
        {count === 0
          ? ' Nothing to clean'
          : ` About to clean ${plural(count, 'item')} · ${formatBytes(plan.totalBytes)}`}
      </Text>
      <Box flexDirection="column" height={Math.min(height, lines.length)}>
        {lines.slice(start, start + height).map((line, i) => (
          <Text key={`${start + i}`} wrap="truncate-end">
            {` ${line}`}
          </Text>
        ))}
      </Box>
      {count > 0 && (
        <Text>
          {` To free ${formatBytes(totals.freed)} · to quarantine ${formatBytes(totals.quarantined)} (${ctx.settings.quarantineDays} d)`}
        </Text>
      )}
      <Buttons
        labels={count === 0 ? ['Back'] : ['Cancel', `Delete ${plural(count, 'item')}`]}
        active={onDelete ? 1 : 0}
      />
      <Text dimColor>
        {count === 0
          ? ' enter or esc: back'
          : ` ${scrolls ? '↑↓ scroll   ' : ''}←→ choose   enter confirm   esc back`}
      </Text>
    </Box>
  );
}
