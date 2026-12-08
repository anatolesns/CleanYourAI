import type { Command } from 'commander';
import {
  addRebuildable,
  isDefaultRebuildable,
  rebuildableWarning,
  removeRebuildable,
} from '../../core/rebuildable.js';
import type { Cli } from '../context.js';

export function registerRebuildable(program: Command, cli: Cli): void {
  const { out, err, begin } = cli;
  const group = program
    .command('rebuildable')
    .description('Manage folders that are regenerated and need not be protected');

  group
    .command('add')
    .argument('<pattern>')
    .description('Treat a folder name (or run of folders) as rebuildable')
    .action(async (pattern: string) => {
      const ctx = await begin(false);
      await addRebuildable(ctx.paths, pattern);
      const warning = rebuildableWarning(pattern);
      if (warning !== null) err(warning);
      out(`Added ${pattern}`);
    });

  group
    .command('remove')
    .argument('<pattern>')
    .description('Stop treating a pattern as rebuildable')
    .action(async (pattern: string) => {
      const ctx = await begin(false);
      await removeRebuildable(ctx.paths, pattern);
      out(`Removed ${pattern}`);
    });

  group
    .command('list')
    .description('List rebuildable patterns')
    .action(async () => {
      const ctx = await begin(false);
      for (const p of ctx.settings.rebuildable) {
        out(`${p} (${isDefaultRebuildable(p) ? 'default' : 'user'})`);
      }
    });
}
