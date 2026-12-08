import type { Ctx, Item } from '../core/types.js';
import { fetchRepo } from '../git/inspect.js';
import { scanOne } from '../scan/index.js';

export async function checkOnline(ctx: Ctx, id: string): Promise<Item | null> {
  const local = await scanOne(ctx, id, { offline: true });
  if (local === null) return null;
  const repo = local.worktree?.repoPath;
  if (repo != null) await fetchRepo(ctx.run, repo);
  return scanOne(ctx, id, { offline: false });
}
