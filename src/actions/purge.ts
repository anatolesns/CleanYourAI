import type { Ctx } from '../core/types.js';
import { purgeArchives } from '../state/archive.js';
import { appendJournal } from '../state/journal.js';
import { purgeQuarantine } from '../state/quarantine.js';

export async function journalPurge(
  ctx: Ctx,
  store: 'quarantine' | 'archives',
  freedBytes: number,
  ids?: string[],
): Promise<void> {
  await appendJournal(ctx.paths, {
    at: ctx.now().toISOString(),
    action: 'purge',
    id: store,
    kind: 'claude-aged',
    path: ctx.paths.dataDir,
    sizeBytes: freedBytes,
    verdict: null,
    evidence: [],
    details: { store, ...(ids !== undefined && { ids }) },
  });
}

// Never throws: each failure comes back as a warning
export async function purgeExpired(ctx: Ctx): Promise<string[]> {
  const warnings: string[] = [];
  const stores: ['quarantine' | 'archives', () => Promise<number>][] = [
    ['quarantine', () => purgeQuarantine(ctx.paths, ctx.now(), { onlyExpired: true })],
    ['archives', () => purgeArchives(ctx, { onlyExpired: true })],
  ];
  for (const [store, purge] of stores) {
    try {
      const freed = await purge();
      if (freed > 0) await journalPurge(ctx, store, freed);
    } catch (err) {
      warnings.push(
        `could not purge expired ${store}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return warnings;
}
