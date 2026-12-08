import { cp, lstat, mkdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { diskUsage } from '../core/size.js';
import type { Ctx, Item } from '../core/types.js';
import { quarantineDir, readManifest, writeManifest } from '../state/quarantine.js';

const DAY_MS = 24 * 3600 * 1000;

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const keptFilesId = (itemId: string): string => `${itemId}-files`;

// The hand-made ignored entries as git printed them, relative to the worktree (dirs end with /)
export const keptEntries = (item: Item): string[] =>
  item.evidence.find((e) => e.check === 'handmade-ignored' && e.status === 'fail')?.entries ?? [];

// Entries come from git or from a manifest file: never let one point outside its root
function inside(entry: string): string {
  const rel = normalize(entry).replace(/\/+$/, '');
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`unsafe kept path: ${entry}`);
  }
  return rel;
}

const present = (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    () => false,
  );

const copy = (from: string, to: string): Promise<void> =>
  cp(from, to, {
    recursive: true,
    preserveTimestamps: true,
    verbatimSymlinks: true,
    errorOnExist: true,
    force: false,
  });

export async function keptBytes(root: string, entries: string[]): Promise<number> {
  const sizes = await Promise.all(entries.map((e) => diskUsage(join(root, inside(e)))));
  return sizes.reduce((sum, s) => sum + s.bytes, 0);
}

export async function keptInQuarantine(ctx: Ctx, itemId: string): Promise<boolean> {
  return present(quarantineDir(ctx.paths, keptFilesId(itemId)));
}

// Copies, never moves: the worktree is left as it was, whatever happens
export async function keepFiles(
  ctx: Ctx,
  item: Item,
  entries: string[],
): Promise<{ quarantineId: string; bytes: number }> {
  const quarantineId = keptFilesId(item.id);
  const dir = quarantineDir(ctx.paths, quarantineId);
  const rels = entries.map(inside);
  await mkdir(dirname(dir), { recursive: true });
  try {
    await mkdir(dir);
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'EEXIST') {
      throw new Error(`kept files already in quarantine as ${quarantineId}`, { cause: err });
    }
    throw err;
  }
  try {
    const bytes = await keptBytes(item.path, entries);
    const now = ctx.now();
    await writeManifest(dir, {
      id: quarantineId,
      originalPath: item.path,
      movedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ctx.settings.quarantineDays * DAY_MS).toISOString(),
      sizeBytes: bytes,
      entries,
    });
    for (const rel of rels) {
      const to = join(dir, 'payload', rel);
      await mkdir(dirname(to), { recursive: true });
      await copy(join(item.path, rel), to);
    }
    return { quarantineId, bytes };
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw new Error(`could not keep the hand-made files: ${message(err)}`, { cause: err });
  }
}

// Never overwrites: an entry present in the worktree is left and reported as skipped
export async function restoreKeptFiles(
  ctx: Ctx,
  quarantineId: string,
  worktreePath: string,
): Promise<{ restored: string[]; skipped: string[] }> {
  const manifest = await readManifest(ctx.paths, quarantineId);
  if (manifest?.entries === undefined) throw new Error(`No kept files for ${quarantineId}`);
  const dir = quarantineDir(ctx.paths, quarantineId);
  const restored: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const entry of manifest.entries) {
    try {
      const rel = inside(entry);
      const to = join(worktreePath, rel);
      if (await present(to)) {
        skipped.push(entry);
        continue;
      }
      await mkdir(dirname(to), { recursive: true });
      try {
        await copy(join(dir, 'payload', rel), to);
      } catch (err) {
        // `to` did not exist: only a partial copy of ours is removed
        await rm(to, { recursive: true, force: true });
        throw err;
      }
      restored.push(entry);
    } catch (err) {
      failed.push(`${entry} (${message(err)})`);
    }
  }
  if (failed.length > 0) {
    const done = restored.length > 0 ? `; restored: ${restored.join(', ')}` : '';
    throw new Error(
      `kept files not restored: ${failed.join(', ')}${done}; they stay in quarantine as ${quarantineId}`,
    );
  }
  await rm(dir, { recursive: true, force: true });
  return { restored, skipped };
}
