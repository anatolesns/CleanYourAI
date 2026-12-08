import type { Group, Item } from '../core/types.js';
import { formatBytes } from '../output/text.js';
import type { Choice } from './state/reducer.js';

// Control characters (C0, DEL, C1) could inject terminal escapes from file names
export const sanitize = (text: string): string => text.replace(/\p{Cc}/gu, '?');

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return max <= 1 ? text.slice(0, Math.max(0, max)) : `${text.slice(0, max - 1)}…`;
}

export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 2) return truncate(text, max);
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function daysLeft(items: Item[]): number | null {
  const days = items.flatMap((i) => i.blockers ?? []).flatMap((b) => b.daysLeft ?? []);
  return days.length === 0 ? null : Math.min(...days);
}

export function groupLabel(group: Group, items: Item[]): string {
  switch (group) {
    case 'now':
      return '● Safe now';
    case 'soon': {
      const days = daysLeft(items);
      return days === null ? '◐ Safe soon' : `◐ Safe in ${plural(days, 'day')}`;
    }
    case 'decide':
      return '◐ Your call';
    case 'risk':
      return '○ Real risk';
    case 'keep':
      return '✕ Keep';
  }
}

export function selectionTotals(
  items: Item[],
  selected: Record<string, Choice>,
): { count: number; bytes: number } {
  const chosen = items.filter((i) => i.id in selected);
  return { count: chosen.length, bytes: chosen.reduce((n, i) => n + i.sizeBytes, 0) };
}

export const selectionText = (totals: { count: number; bytes: number }): string =>
  `${plural(totals.count, 'item')} · ${formatBytes(totals.bytes)}`;
