import { createHash } from 'node:crypto';
import type { ItemKind } from './types.js';

export function itemId(kind: ItemKind, path: string): string {
  return createHash('sha1').update(`${kind}\0${path}`).digest('hex').slice(0, 7);
}
