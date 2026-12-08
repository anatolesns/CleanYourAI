import type { Choice } from '../state/reducer.js';
import { type Row } from '../state/rows.js';
import { CommandRow } from './CommandRow.js';
import { GroupHeader } from './GroupHeader.js';
import { ItemRow } from './ItemRow.js';
import { SmallItemsRow } from './SmallItemsRow.js';

export function RowLine({
  row,
  active,
  selected,
  selection,
  skipped,
  showSkipped,
  width,
}: {
  row: Row;
  active: boolean;
  selected: Record<string, Choice>;
  selection: { count: number; bytes: number };
  skipped: number;
  showSkipped: boolean;
  width: number;
}) {
  switch (row.kind) {
    case 'group':
      return <GroupHeader row={row} active={active} width={width} />;
    case 'item':
      return (
        <ItemRow item={row.item} active={active} choice={selected[row.item.id]} width={width} />
      );
    case 'small':
      return <SmallItemsRow row={row} active={active} width={width} />;
    case 'command':
      return (
        <CommandRow
          command={row.command}
          active={active}
          selection={selection}
          skipped={skipped}
          showSkipped={showSkipped}
          width={width}
        />
      );
  }
}
