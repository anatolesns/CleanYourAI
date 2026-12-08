import { randomUUID } from 'node:crypto';
import { cp, link, lstat, mkdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { diskUsage } from '../core/size.js';
import type { Ctx, Item } from '../core/types.js';
import { quarantineDir, readManifest, writeManifest } from '../state/quarantine.js';

const DAY_MS = 24 * 3600 * 1000;

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const keptFilesId = (itemId: string): string => `${itemId}-files`;

const payloadOf = (ctx: Ctx, quarantineId: string): string =>
  join(quarantineDir(ctx.paths, quarantineId), 'payload');

// How to get kept files back, for every message that leaves them in quarantine
export const keptHint = (ctx: Ctx, quarantineId: string): string =>
  `restore them with cya restore ${quarantineId} (files in ${payloadOf(ctx, quarantineId)})`;

export const alreadyKept = (quarantineId: string): string =>
  `kept files already in quarantine as ${quarantineId}: run cya restore ${quarantineId} or cya purge ${quarantineId} first`;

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
      throw new Error(alreadyKept(quarantineId), { cause: err });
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

export interface KeptRestore {
  restored: string[];
  skipped: { entry: string; reason: 'already present' | 'parent is outside the worktree' }[];
}

// The nearest existing ancestor of `to` must resolve inside the worktree
async function parentInside(rootReal: string, to: string): Promise<boolean> {
  let parent = dirname(to);
  while (!(await present(parent))) parent = dirname(parent);
  const real = await realpath(parent);
  return real === rootReal || real.startsWith(`${rootReal}${sep}`);
}

const isCode = (err: unknown, code: string): boolean =>
  err instanceof Error && 'code' in err && err.code === code;

// Copies next to `to`, then puts it in place only if `to` is still absent; false when it is not.
// Only the temporary copy is ever removed.
async function place(from: string, to: string): Promise<boolean> {
  const tmp = join(dirname(to), `.${basename(to)}.cya-tmp-${randomUUID().slice(0, 8)}`);
  try {
    await copy(from, tmp);
    if (!(await lstat(tmp)).isDirectory()) {
      try {
        await link(tmp, to);
        return true;
      } catch (err) {
        if (isCode(err, 'EEXIST')) return false;
        // No hard links on this filesystem: fall back to check-then-rename
      }
    }
    if (await present(to)) return false;
    await rename(tmp, to);
    return true;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// Never overwrites: an entry present in the worktree is skipped and stays in quarantine.
// Restored entries leave the quarantine; the entry goes once nothing is left.
export async function restoreKeptFiles(
  ctx: Ctx,
  quarantineId: string,
  worktreePath: string,
): Promise<KeptRestore> {
  const manifest = await readManifest(ctx.paths, quarantineId);
  if (manifest?.entries === undefined) throw new Error(`No kept files for ${quarantineId}`);
  const dir = quarantineDir(ctx.paths, quarantineId);
  const payload = payloadOf(ctx, quarantineId);
  if (
    !(await stat(worktreePath).then(
      (s) => s.isDirectory(),
      () => false,
    ))
  ) {
    throw new Error(
      `Cannot restore kept files: ${worktreePath} is not a directory; they are in ${payload}`,
    );
  }
  const rootReal = await realpath(worktreePath);
  const result: KeptRestore = { restored: [], skipped: [] };
  const failed: string[] = [];
  for (const entry of manifest.entries) {
    try {
      const rel = inside(entry);
      const to = join(worktreePath, rel);
      if (await present(to)) {
        result.skipped.push({ entry, reason: 'already present' });
      } else if (!(await parentInside(rootReal, to))) {
        result.skipped.push({ entry, reason: 'parent is outside the worktree' });
      } else {
        await mkdir(dirname(to), { recursive: true });
        if (await place(join(payload, rel), to)) result.restored.push(entry);
        else result.skipped.push({ entry, reason: 'already present' });
      }
    } catch (err) {
      failed.push(`${entry} (${message(err)})`);
    }
  }
  const left = manifest.entries.filter((e) => !result.restored.includes(e));
  if (left.length === 0) {
    await rm(dir, { recursive: true, force: true });
    return result;
  }
  if (result.restored.length > 0) {
    // The manifest first: a payload never goes before it stops being listed
    await writeManifest(dir, {
      ...manifest,
      entries: left,
      sizeBytes: await keptBytes(payload, left),
    });
    for (const e of result.restored)
      await rm(join(payload, inside(e)), { recursive: true, force: true });
  }
  if (failed.length > 0) {
    const done = result.restored.length > 0 ? `; restored: ${result.restored.join(', ')}` : '';
    throw new Error(
      `kept files not restored: ${failed.join(', ')}${done}; ${keptHint(ctx, quarantineId)}`,
    );
  }
  return result;
}

export function describeKeptRestore(ctx: Ctx, quarantineId: string, r: KeptRestore): string[] {
  const parts: string[] = [];
  if (r.restored.length > 0) parts.push(`restored kept files ${r.restored.join(', ')}`);
  const where = `kept in quarantine as ${quarantineId}; once fixed, ${keptHint(ctx, quarantineId)}`;
  const shown = (reason: KeptRestore['skipped'][number]['reason']): string =>
    r.skipped
      .filter((s) => s.reason === reason)
      .map((s) => s.entry)
      .join(', ');
  if (shown('already present') !== '')
    parts.push(`not overwritten: ${shown('already present')} (${where})`);
  if (shown('parent is outside the worktree') !== '')
    parts.push(
      `not restored: ${shown('parent is outside the worktree')} (parent is outside the worktree; ${where})`,
    );
  return parts;
}
