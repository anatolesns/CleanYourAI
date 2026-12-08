import { basename } from 'node:path';
import { Box, Text } from 'ink';
import { useMemo } from 'react';
import type { Ctx } from '../../core/types.js';
import { sanitize } from '../format.js';
import { useClean, type CleanInput } from '../hooks/useClean.js';
import { useFits } from '../hooks/useFits.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { NarrowNotice } from './NarrowNotice.js';
import { PreviewScreen } from './PreviewScreen.js';
import { ProgressScreen } from './ProgressScreen.js';
import { SummaryScreen } from './SummaryScreen.js';

// The clean flow: preview, per-item confirmations, progress, summary
export function CleanScreen({ ctx, ...input }: { ctx: Ctx } & Omit<CleanInput, 'limited'>) {
  const { fits, narrow } = useFits();
  // a too small terminal hides the flow but never stops it
  const view = useClean(ctx, { ...input, limited: !fits });
  const plan = 'plan' in view ? view.plan : 'run' in view ? view.run.plan : null;
  const { items } = input;
  const names = useMemo(
    () =>
      new Map(
        [...items, ...(plan?.steps.map((s) => s.item) ?? [])].map((i) => [i.id, basename(i.path)]),
      ),
    [items, plan],
  );
  if (!fits) return <NarrowNotice narrow={narrow} />;
  switch (view.name) {
    case 'planning':
      return (
        <Box flexDirection="column">
          <Text>
            {input.scanning
              ? ' Preparing the clean… (waiting for the online check)'
              : ' Preparing the clean… (checking remotes)'}
          </Text>
          <Text dimColor> esc back</Text>
        </Box>
      );
    case 'failed':
      return (
        <Box flexDirection="column">
          <Text color="red"> Clean failed: {sanitize(view.error)}</Text>
          <Text dimColor> enter or esc: back</Text>
        </Box>
      );
    case 'preview':
      return <PreviewScreen ctx={ctx} plan={view.plan} onDelete={view.onDelete} names={names} />;
    case 'confirm':
      return <ConfirmDialog ctx={ctx} step={view.step} onYes={view.onYes} />;
    case 'running':
      return <ProgressScreen run={view.run} names={names} />;
    case 'summary':
      return <SummaryScreen result={view.result} interrupted={view.interrupted} names={names} />;
  }
}
