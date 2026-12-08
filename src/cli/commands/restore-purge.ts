import type { Command } from 'commander';
import { journalPurge } from '../../actions/purge.js';
import { restore } from '../../actions/restore.js';
import { assertSafeId } from '../../core/ids.js';
import { formatBytes } from '../../output/text.js';
import { createPrompter } from '../../prompt.js';
import { hasArchive, listArchives, purgeArchives } from '../../state/archive.js';
import { latestFor } from '../../state/journal.js';
import { listQuarantine, purgeQuarantine } from '../../state/quarantine.js';
import { NO_TTY, type Cli } from '../context.js';

export function registerRestorePurge(program: Command, cli: Cli): void {
  const { io, out, err, begin, interrupt } = cli;

  program
    .command('restore')
    .argument('<id>')
    .description('Restore a cleaned item from quarantine, archive or the journal')
    .option('--dry-run', 'only check that something can be restored')
    .action(async (id: string, o: { dryRun?: boolean }) => {
      assertSafeId(id);
      // No startup purge: it could delete the very item asked for
      const ctx = await begin(true);
      if (o.dryRun === true) {
        const known =
          (await listQuarantine(ctx.paths)).some((q) => q.id === id) ||
          (await hasArchive(ctx.paths, id)) ||
          (await latestFor(ctx.paths, id)) !== null;
        if (!known) throw new Error(`Nothing to restore for ${id}`);
        out(`Would restore ${id}`);
        return;
      }
      out(await restore(ctx, id));
    });

  program
    .command('purge')
    .argument('[id...]')
    .description('Permanently delete quarantined items (or archives with --archives)')
    .option('--archives', 'purge session archives instead of the quarantine')
    .option('--dry-run', 'show what would be deleted')
    .action(async (ids: string[], o: { archives?: boolean; dryRun?: boolean }) => {
      for (const id of ids) assertSafeId(id);
      const dry = o.dryRun === true;
      if (!dry && !io.isTTY) {
        err(NO_TTY);
        cli.code = 2;
        return;
      }
      const ctx = await begin(dry);
      const only = ids.length > 0 ? ids : undefined;
      const store = o.archives === true ? 'archives' : 'quarantine';
      const listed =
        store === 'archives'
          ? (await listArchives(ctx.paths)).map((a) => ({
              id: a.id,
              sizeBytes: a.sizeBytes,
              where: a.originalDirs.join(', '),
              expiresAt: a.expiresAt,
              pinned: a.pinnedMemory,
            }))
          : (await listQuarantine(ctx.paths)).map((q) => ({
              id: q.id,
              sizeBytes: q.sizeBytes,
              where: q.originalPath,
              expiresAt: q.expiresAt,
              pinned: false,
            }));
      const found = listed.filter((e) => !only || only.includes(e.id));
      for (const e of found) {
        out(
          `${e.id}  ${formatBytes(e.sizeBytes)}  ${e.where}  expires ${e.expiresAt.slice(0, 10)}${e.pinned ? '  kept (contains Claude memory)' : ''}`,
        );
      }
      for (const id of (only ?? []).filter((id) => !listed.some((e) => e.id === id))) {
        out(`${id}: unknown, nothing to purge`);
      }
      const deletable = found.filter((e) => !e.pinned).length;
      out(`${deletable} ${store} entr${deletable === 1 ? 'y' : 'ies'} to delete`);
      if (deletable === 0) return;
      if (dry) return;
      const prompter = createPrompter(io.stdin, io.stdout, interrupt);
      try {
        if (!(await prompter.confirm(`Delete these ${store} permanently? [y/N] `))) {
          out('Nothing was changed.');
          return;
        }
      } finally {
        prompter.close();
      }
      const freed =
        store === 'archives'
          ? await purgeArchives(ctx, {
              onlyExpired: false,
              ...(only && { ids: only }),
              onPinned: (id) => out(`kept ${id}: contains Claude memory with nowhere to merge`),
            })
          : await purgeQuarantine(ctx.paths, ctx.now(), {
              onlyExpired: false,
              ...(only && { ids: only }),
            });
      try {
        await journalPurge(ctx, store, freed, only);
      } catch (e) {
        err(
          `cya: warning: could not write the journal: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      out(`Freed ${formatBytes(freed)}`);
    });
}
