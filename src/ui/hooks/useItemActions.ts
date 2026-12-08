import { addRebuildable } from '../../core/rebuildable.js';
import type { Ctx } from '../../core/types.js';

// Side effects of the item menu: both end with the item recomputed in the list.
export function useItemActions(ctx: Ctx, refresh: (id: string) => Promise<void>) {
  return {
    checkOnline: (id: string) => refresh(id),
    async markRebuildable(id: string, pattern: string): Promise<string | null> {
      try {
        ctx.settings = await addRebuildable(ctx.paths, pattern);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      await refresh(id);
      return null;
    },
  };
}
