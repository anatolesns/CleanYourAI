import type { Group, Item } from '../../core/types.js';
import type { UiState } from './reducer.js';

export type Row =
  | { kind: 'group'; group: Group; bytes: number; count: number; folded: boolean; items: Item[] }
  | { kind: 'item'; item: Item }
  | {
      kind: 'small';
      group: Group;
      count: number;
      bytes: number;
      folded: boolean;
      items: Item[];
    }
  | { kind: 'command'; command: 'clean' | 'show-skipped' | 'check-all' };

export const isSmall = (item: Item): boolean => item.sizeBytes < 1_000_000;

const total = (items: Item[]): number => items.reduce((n, i) => n + i.sizeBytes, 0);

export function buildRows(
  items: Item[],
  ui: Pick<UiState, 'folded' | 'smallOpen'>,
  skipped: number,
): Row[] {
  const rows: Row[] = [];
  for (const group of ['now', 'soon', 'decide', 'risk', 'keep'] satisfies Group[]) {
    const members = items
      .filter((i) => i.group === group)
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
    if (members.length === 0) continue;
    const folded = ui.folded[group];
    rows.push({
      kind: 'group',
      group,
      bytes: total(members),
      count: members.length,
      folded,
      items: members,
    });
    if (folded) continue;
    for (const item of members) if (!isSmall(item)) rows.push({ kind: 'item', item });
    const small = members.filter(isSmall);
    if (small.length === 0) continue;
    const open = ui.smallOpen[group];
    rows.push({
      kind: 'small',
      group,
      count: small.length,
      bytes: total(small),
      folded: !open,
      items: small,
    });
    if (open) for (const item of small) rows.push({ kind: 'item', item });
  }
  rows.push({ kind: 'command', command: 'clean' });
  if (skipped > 0) rows.push({ kind: 'command', command: 'show-skipped' });
  rows.push({ kind: 'command', command: 'check-all' });
  return rows;
}

export function rowKey(row: Row): string {
  switch (row.kind) {
    case 'group':
    case 'small':
      return `${row.kind}:${row.group}`;
    case 'item':
      return `item:${row.item.id}`;
    case 'command':
      return `command:${row.command}`;
  }
}
