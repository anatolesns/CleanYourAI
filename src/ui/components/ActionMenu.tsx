import { basename } from 'node:path';
import { Box, Text } from 'ink';
import type { Ctx, Item } from '../../core/types.js';
import { formatBytes } from '../../output/text.js';
import { sanitize } from '../format.js';
import { useActionMenu } from '../hooks/useActionMenu.js';
import { useItemActions } from '../hooks/useItemActions.js';
import { useFits } from '../hooks/useFits.js';
import { menuEntries } from '../state/menu.js';
import type { UiAction } from '../state/reducer.js';
import { InfoView } from './InfoView.js';
import { MenuList } from './MenuList.js';
import { NarrowNotice } from './NarrowNotice.js';
import { RebuildableInput } from './RebuildableInput.js';

const FOOTER = {
  list: ' ↑↓ move   enter run   esc back',
  checking: ' checking…',
  input: ' enter confirm   esc cancel',
  info: ' enter or esc: back',
} as const;

export function ActionMenu({
  ctx,
  item,
  selected,
  refresh,
  dispatch,
}: {
  ctx: Ctx;
  item: Item;
  selected: boolean;
  refresh: (id: string) => Promise<void>;
  dispatch: (action: UiAction) => void;
}) {
  const { columns: width, fits, narrow } = useFits();
  const entries = menuEntries(item, selected, ctx.settings);
  const actions = useItemActions(ctx, refresh);
  const { cursor, view } = useActionMenu(item, entries, actions, dispatch, !fits);
  if (!fits) return <NarrowNotice narrow={narrow} />;
  return (
    <Box flexDirection="column" width={width}>
      <Text bold>
        {' '}
        {sanitize(basename(item.path))} · {formatBytes(item.sizeBytes)}
      </Text>
      {view.name === 'list' && <MenuList entries={entries} cursor={cursor} width={width - 1} />}
      {view.name === 'checking' && <Text dimColor> checking…</Text>}
      {view.name === 'input' && <RebuildableInput value={view.value} error={view.error} />}
      {view.name === 'info' && <InfoView text={view.text} />}
      <Text dimColor>{FOOTER[view.name]}</Text>
    </Box>
  );
}
