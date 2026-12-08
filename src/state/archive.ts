import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { exists } from '../core/fs.js';
import { isSafeId } from '../core/ids.js';
import type { Ctx, Paths } from '../core/types.js';
import type { SessionDir } from '../detect/claude-projects.js';
import { tarCreate, tarExtract } from '../platform/linux.js';

interface ArchiveEntry {
  id: string;
  originalDirs: string[];
  createdAt: string;
  expiresAt: string;
  sizeBytes: number;
  pinnedMemory: boolean;
}

const DAY_MS = 24 * 3600 * 1000;

const root = (paths: Paths): string => join(paths.dataDir, 'archives');
const indexFile = (paths: Paths): string => join(root(paths), 'index.json');
const archiveFile = (paths: Paths, id: string, dir: string): string =>
  join(root(paths), id, `${basename(dir)}.tar.gz`);

function isEntry(v: unknown): v is ArchiveEntry {
  return (
    typeof v === 'object' &&
    v !== null &&
    'id' in v &&
    typeof v.id === 'string' &&
    isSafeId(v.id) &&
    'originalDirs' in v &&
    Array.isArray(v.originalDirs) &&
    v.originalDirs.every((d) => typeof d === 'string') &&
    'createdAt' in v &&
    typeof v.createdAt === 'string' &&
    'expiresAt' in v &&
    typeof v.expiresAt === 'string' &&
    'sizeBytes' in v &&
    typeof v.sizeBytes === 'number' &&
    'pinnedMemory' in v &&
    typeof v.pinnedMemory === 'boolean'
  );
}

// A missing index is empty; an unreadable one throws so it is never overwritten
async function readIndex(paths: Paths): Promise<ArchiveEntry[]> {
  let text: string;
  try {
    text = await readFile(indexFile(paths), 'utf8');
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return [];
    throw err;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Archive index ${indexFile(paths)} is corrupt; fix or remove it by hand`);
  }
  if (!Array.isArray(data) || !data.every(isEntry)) {
    throw new Error(`Archive index ${indexFile(paths)} is corrupt; fix or remove it by hand`);
  }
  return data;
}

async function writeIndex(paths: Paths, entries: ArchiveEntry[]): Promise<void> {
  await mkdir(root(paths), { recursive: true });
  const tmp = `${indexFile(paths)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(entries, null, 2)}\n`);
  await rename(tmp, indexFile(paths));
}

async function verifyArchive(ctx: Ctx, archive: string): Promise<number> {
  const size = (await stat(archive)).size;
  const listing = await ctx.run('tar', ['-tzf', archive], { timeoutMs: 600_000 });
  if (size === 0 || listing.code !== 0 || listing.stdout.trim() === '') {
    throw new Error(`Archive verification failed for ${archive}; original kept`);
  }
  return size;
}

export async function archiveSessions(
  ctx: Ctx,
  id: string,
  dirs: SessionDir[],
  keepMemory: boolean,
): Promise<void> {
  const { paths } = ctx;
  if (!isSafeId(id)) throw new Error(`Invalid archive id ${id}`);
  if (dirs.length === 0) throw new Error('Nothing to archive');
  if (new Set(dirs.map((d) => basename(d.dir))).size !== dirs.length) {
    throw new Error('Two session folders share the same name');
  }
  const entries = await readIndex(paths);
  if (entries.some((e) => e.id === id)) throw new Error(`Archive ${id} already exists`);
  const idDir = join(root(paths), id);
  // Without an index entry it is a partial leftover of an interrupted run, never the only copy
  await rm(idDir, { recursive: true, force: true });
  await mkdir(idDir, { recursive: true });
  try {
    let sizeBytes = 0;
    for (const { dir } of dirs) {
      const archive = archiveFile(paths, id, dir);
      await tarCreate(ctx.run, archive, dirname(dir), basename(dir));
      sizeBytes += await verifyArchive(ctx, archive);
    }
    const now = ctx.now();
    await writeIndex(paths, [
      ...entries,
      {
        id,
        originalDirs: dirs.map((d) => d.dir),
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + ctx.settings.archiveDays * DAY_MS).toISOString(),
        sizeBytes,
        pinnedMemory: keepMemory,
      },
    ]);
  } catch (err) {
    await rm(idDir, { recursive: true, force: true });
    throw err;
  }
  for (const { dir } of dirs) await rm(dir, { recursive: true });
}

export async function restoreArchive(ctx: Ctx, id: string): Promise<string[]> {
  const { paths } = ctx;
  const entries = await readIndex(paths);
  const entry = entries.find((e) => e.id === id);
  if (entry === undefined) throw new Error(`No archive ${id}`);
  for (const dir of entry.originalDirs) {
    if (await exists(dir)) throw new Error(`Cannot restore: ${dir} already exists`);
    if (!(await exists(archiveFile(paths, id, dir)))) {
      throw new Error(`Archive file for ${dir} is missing`);
    }
  }
  try {
    for (const dir of entry.originalDirs) {
      await mkdir(dirname(dir), { recursive: true });
      await tarExtract(ctx.run, archiveFile(paths, id, dir), dirname(dir));
    }
  } catch (err) {
    for (const dir of entry.originalDirs) await rm(dir, { recursive: true, force: true });
    throw err;
  }
  await writeIndex(
    paths,
    entries.filter((e) => e.id !== id),
  );
  await rm(join(root(paths), id), { recursive: true, force: true });
  return entry.originalDirs;
}

export async function purgeArchives(
  ctx: Ctx,
  opts: { ids?: string[]; onlyExpired: boolean; onPinned?: (id: string) => void },
): Promise<number> {
  const { paths } = ctx;
  const entries = await readIndex(paths);
  const removed = new Set<string>();
  let freed = 0;
  try {
    for (const entry of entries) {
      if (opts.ids !== undefined && !opts.ids.includes(entry.id)) continue;
      if (entry.pinnedMemory) {
        if (opts.ids !== undefined) opts.onPinned?.(entry.id);
        continue;
      }
      if (opts.onlyExpired && new Date(entry.expiresAt).getTime() > ctx.now().getTime()) continue;
      await rm(join(root(paths), entry.id), { recursive: true, force: true });
      removed.add(entry.id);
      freed += entry.sizeBytes;
    }
  } finally {
    if (removed.size > 0) {
      await writeIndex(
        paths,
        entries.filter((e) => !removed.has(e.id)),
      );
    }
  }
  return freed;
}

export async function archiveStats(paths: Paths): Promise<{ count: number; bytes: number }> {
  const entries = await readIndex(paths);
  return { count: entries.length, bytes: entries.reduce((sum, e) => sum + e.sizeBytes, 0) };
}

export async function hasArchive(paths: Paths, id: string): Promise<boolean> {
  return (await readIndex(paths)).some((e) => e.id === id);
}

export async function listArchives(paths: Paths): Promise<ArchiveEntry[]> {
  return readIndex(paths);
}
