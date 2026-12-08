import type { Item } from '../../core/types.js';

export function replaceItem(items: Item[], id: string, item: Item | null): Item[] {
  if (item === null) return items.filter((i) => i.id !== id);
  return items.some((i) => i.id === id)
    ? items.map((i) => (i.id === id ? item : i))
    : [...items, item];
}

// Single-item checks that finished during a whole scan are newer than its result
export function withChecks(items: Item[], checks: Map<string, Item | null>): Item[] {
  let out = items;
  for (const [id, item] of checks) out = replaceItem(out, id, item);
  return out;
}
