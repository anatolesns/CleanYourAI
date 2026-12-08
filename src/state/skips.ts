import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Item, Paths } from '../core/types.js';

export type SkipEntry = { at: string; sizeBytes: number };

const DAY_MS = 24 * 3600 * 1000;
const GROWTH_FACTOR = 1.5;

const file = (paths: Paths): string => join(paths.dataDir, 'skips.json');

function isEntry(v: unknown): v is SkipEntry {
  return (
    typeof v === 'object' &&
    v !== null &&
    'at' in v &&
    typeof v.at === 'string' &&
    'sizeBytes' in v &&
    typeof v.sizeBytes === 'number'
  );
}

export async function loadSkips(paths: Paths): Promise<Record<string, SkipEntry>> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file(paths), 'utf8'));
  } catch {
    return {};
  }
  if (typeof data !== 'object' || data === null) return {};
  return Object.fromEntries(Object.entries(data).filter(([, v]) => isEntry(v)));
}

export async function addSkip(paths: Paths, item: Item, now: Date): Promise<void> {
  const skips = await loadSkips(paths);
  skips[item.id] = { at: now.toISOString(), sizeBytes: item.sizeBytes };
  await mkdir(paths.dataDir, { recursive: true });
  const tmp = `${file(paths)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(skips, null, 2)}\n`);
  await rename(tmp, file(paths));
}

export function isSkipped(
  entry: SkipEntry | undefined,
  item: Item,
  now: Date,
  skipDays: number,
): boolean {
  if (entry === undefined) return false;
  const age = now.getTime() - new Date(entry.at).getTime();
  const grown =
    item.sizeBytes >= entry.sizeBytes * GROWTH_FACTOR && item.sizeBytes > entry.sizeBytes;
  return age < skipDays * DAY_MS && !grown;
}
