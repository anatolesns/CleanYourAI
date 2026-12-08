import { cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assertSafeId, isSafeId } from '../core/ids.js';
import type { Item, Paths } from '../core/types.js';

export interface Manifest {
  id: string;
  originalPath: string;
  movedAt: string;
  expiresAt: string;
  sizeBytes: number;
  // Kept files: paths relative to originalPath, copied under payload/
  entries?: string[];
}

type RenameFn = (from: string, to: string) => Promise<void>;

const DAY_MS = 24 * 3600 * 1000;

const root = (paths: Paths): string => join(paths.dataDir, 'quarantine');

export const quarantineDir = (paths: Paths, id: string): string => join(root(paths), id);

const exists = (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    () => false,
  );

class SourceRemovalError extends Error {}

async function move(src: string, dest: string, renameFn: RenameFn): Promise<void> {
  try {
    await renameFn(src, dest);
    return;
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'EXDEV')) throw err;
  }
  try {
    await cp(src, dest, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
  } catch (err) {
    await rm(dest, { recursive: true, force: true });
    throw err;
  }
  try {
    await rm(src, { recursive: true });
  } catch (err) {
    throw new SourceRemovalError(`Copied to ${dest} but could not remove ${src}`, { cause: err });
  }
}

function isManifest(v: unknown): v is Manifest {
  return (
    typeof v === 'object' &&
    v !== null &&
    'id' in v &&
    typeof v.id === 'string' &&
    isSafeId(v.id) &&
    'originalPath' in v &&
    typeof v.originalPath === 'string' &&
    'movedAt' in v &&
    typeof v.movedAt === 'string' &&
    'expiresAt' in v &&
    typeof v.expiresAt === 'string' &&
    'sizeBytes' in v &&
    typeof v.sizeBytes === 'number' &&
    (!('entries' in v) ||
      (Array.isArray(v.entries) && v.entries.every((e) => typeof e === 'string')))
  );
}

export async function readManifest(paths: Paths, id: string): Promise<Manifest | null> {
  if (!isSafeId(id)) return null;
  try {
    const data: unknown = JSON.parse(
      await readFile(join(root(paths), id, 'manifest.json'), 'utf8'),
    );
    return isManifest(data) ? data : null;
  } catch {
    return null;
  }
}

export async function quarantine(
  paths: Paths,
  item: Item,
  now: Date,
  days: number,
  renameFn: RenameFn = rename,
): Promise<void> {
  assertSafeId(item.id);
  await mkdir(root(paths), { recursive: true });
  const dir = join(root(paths), item.id);
  await mkdir(dir);
  try {
    await writeManifest(dir, {
      id: item.id,
      originalPath: item.path,
      movedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
      sizeBytes: item.sizeBytes,
    });
    await move(item.path, join(dir, 'payload'), renameFn);
  } catch (err) {
    // After a full copy the quarantine holds the only complete data: keep it
    if (!(err instanceof SourceRemovalError)) await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

export async function writeManifest(dir: string, manifest: Manifest): Promise<void> {
  const tmp = join(dir, 'manifest.json.tmp');
  await writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(tmp, join(dir, 'manifest.json'));
}

export async function restoreQuarantined(
  paths: Paths,
  id: string,
  renameFn: RenameFn = rename,
): Promise<string> {
  assertSafeId(id);
  const manifest = await readManifest(paths, id);
  if (manifest === null) throw new Error(`Nothing in quarantine for ${id}`);
  if (manifest.entries !== undefined) {
    throw new Error(`${id} holds kept files of ${manifest.originalPath}: restore that worktree`);
  }
  const dest = manifest.originalPath;
  const payload = join(root(paths), id, 'payload');
  if (!(await exists(payload))) throw new Error(`Quarantined payload for ${id} is missing`);
  if (await exists(dest)) throw new Error(`Cannot restore: ${dest} already exists`);
  await mkdir(dirname(dest), { recursive: true });
  await move(payload, dest, renameFn);
  await rm(join(root(paths), id), { recursive: true, force: true }).catch(() => undefined);
  return dest;
}

export async function listQuarantine(
  paths: Paths,
): Promise<{ id: string; originalPath: string; expiresAt: string; sizeBytes: number }[]> {
  let names: string[];
  try {
    names = await readdir(root(paths));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const m = await readManifest(paths, name);
    if (m !== null) {
      out.push({
        id: m.id,
        originalPath: m.originalPath,
        expiresAt: m.expiresAt,
        sizeBytes: m.sizeBytes,
      });
    }
  }
  return out;
}

export async function purgeQuarantine(
  paths: Paths,
  now: Date,
  opts: { ids?: string[]; onlyExpired: boolean },
): Promise<number> {
  let freed = 0;
  for (const entry of await listQuarantine(paths)) {
    if (opts.ids !== undefined && !opts.ids.includes(entry.id)) continue;
    if (opts.onlyExpired && new Date(entry.expiresAt).getTime() > now.getTime()) continue;
    await rm(join(root(paths), entry.id), { recursive: true, force: true });
    freed += entry.sizeBytes;
  }
  return freed;
}
