import { homedir } from 'node:os';
import stringWidth from 'string-width';
import type { Group, Item } from '../core/types.js';
import { displayName, kindLabel } from '../output/describe.js';
import { formatBytes } from '../output/text.js';
import type { Choice } from './state/reducer.js';

// Control characters (C0, DEL, C1) could inject terminal escapes from file names
export const sanitize = (text: string): string => text.replace(/\p{Cc}/gu, '?');

const segmenter = new Intl.Segmenter();
const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), (g) => g.segment);

// Keeps whole characters whose total display width fits
function fit(parts: string[], max: number, fromEnd = false): string {
  const ordered = fromEnd ? [...parts].reverse() : parts;
  const out: string[] = [];
  let used = 0;
  for (const part of ordered) {
    used += stringWidth(part);
    if (used > max) break;
    out.push(part);
  }
  return (fromEnd ? out.reverse() : out).join('');
}

export function truncate(text: string, max: number): string {
  if (stringWidth(text) <= max) return text;
  return max <= 1 ? fit(graphemes(text), Math.max(0, max)) : `${fit(graphemes(text), max - 1)}…`;
}

export function truncateMiddle(text: string, max: number): string {
  if (stringWidth(text) <= max) return text;
  if (max <= 2) return truncate(text, max);
  const parts = graphemes(text);
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${fit(parts, head)}…${fit(parts, keep - head, true)}`;
}

export const NAME_WIDTH = 28;

// Readable name, cut to NAME_WIDTH: hashes and encoded paths say little
export const itemName = (item: Item): string =>
  truncateMiddle(sanitize(displayName(item, homedir())), NAME_WIDTH);

export const itemTitle = (item: Item): string => `${kindLabel(item)} ${itemName(item)}`;

export function progressBar(done: number, total: number, width: number): string {
  const filled = total <= 0 ? 0 : Math.round((Math.min(done, total) / total) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function daysLeft(items: Item[]): number | null {
  const days = items.flatMap((i) => i.blockers ?? []).flatMap((b) => b.daysLeft ?? []);
  return days.length === 0 ? null : Math.min(...days);
}

export function groupLabel(group: Group): string {
  switch (group) {
    case 'now':
      return '● Safe to delete';
    case 'soon':
      return '◐ Used recently: safe to delete later';
    case 'decide':
      return '◐ Check before deleting';
    case 'risk':
      return '○ Risky: work could be lost';
    case 'keep':
      return '✕ Keep: still needed';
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
