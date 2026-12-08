import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { saveSettings } from '../../core/config.js';
import { isProtected } from '../../detect/others.js';
import { scanOne } from '../../scan/index.js';
import { addSkip } from '../../state/skips.js';
import type { Cli } from '../context.js';

export function registerSources(program: Command, cli: Cli): void {
  const { out, begin } = cli;

  program
    .command('add')
    .argument('<path>')
    .description('Add a folder of yours to the scanned sources')
    .action(async (path: string) => {
      const ctx = await begin(false);
      const abs = resolve(path);
      if (isProtected(ctx.paths, abs)) throw new Error(`${abs} is protected`);
      if ((await stat(abs).catch(() => null)) === null) throw new Error(`${abs} does not exist`);
      if (!ctx.settings.sources.includes(abs)) {
        await saveSettings(ctx.paths, { ...ctx.settings, sources: [...ctx.settings.sources, abs] });
      }
      out(`Added ${abs}`);
    });

  program
    .command('remove')
    .argument('<path>')
    .description('Remove a folder from the scanned sources')
    .action(async (path: string) => {
      const ctx = await begin(false);
      const abs = resolve(path);
      if (!ctx.settings.sources.includes(abs)) throw new Error(`${abs} is not a source`);
      await saveSettings(ctx.paths, {
        ...ctx.settings,
        sources: ctx.settings.sources.filter((s) => s !== abs),
      });
      out(`Removed ${abs}`);
    });

  program
    .command('list-sources')
    .description('List the folders added with `add`')
    .action(async () => {
      const ctx = await begin(false);
      for (const s of ctx.settings.sources) out(s);
    });

  program
    .command('skip')
    .argument('<id>')
    .description('Hide an item until it grows or the skip period ends')
    .action(async (id: string) => {
      const ctx = await begin(false);
      const item = await scanOne(ctx, id, { offline: true });
      if (item === null) throw new Error(`no item ${id}`);
      await addSkip(ctx.paths, item, ctx.now());
      out(`Skipped ${id}`);
    });
}
