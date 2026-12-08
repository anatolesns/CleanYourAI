import { createHash } from 'node:crypto';
import type { ItemKind } from './types.js';

export function itemId(kind: ItemKind, path: string): string {
  return createHash('sha1').update(`${kind}\0${path}`).digest('hex').slice(0, 7);
}

// Ids name folders under the data dir: no separators, no `.` or `..`
export function isSafeId(id: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..';
}

export function assertSafeId(id: string): void {
  if (!isSafeId(id)) throw new Error(`invalid id ${JSON.stringify(id)}`);
}
