import type { Command } from 'commander';
import { checkOnline } from '../../actions/online.js';
import { renderItem, renderScan } from '../../output/text.js';
import { scan, scanOne } from '../../scan/index.js';
import type { Cli } from '../context.js';

export function registerScanShow(program: Command, cli: Cli): void {
  const { out, err, json, begin } = cli;

  program
    .command('scan')
    .description('List leftovers with a verdict (safe, check, keep)')
    .option('--json', 'print JSON only')
    .option('--offline', 'do not fetch or query forges')
    .option('--all', 'include skipped items')
    .action(async (o: { json?: boolean; offline?: boolean; all?: boolean }) => {
      const ctx = await begin(false);
      const result = await scan(ctx, {
        offline: o.offline === true,
        includeSkipped: o.all === true,
      });
      if (o.json === true) json(result);
      else out(renderScan(result, { offline: o.offline === true }));
    });

  program
    .command('show')
    .argument('<id>')
    .description('Show one item with its evidence')
    .option('--json', 'print JSON only')
    .option('--offline', 'do not query forges')
    .action(async (id: string, o: { json?: boolean; offline?: boolean }) => {
      const ctx = await begin(false);
      const item = o.offline
        ? await scanOne(ctx, id, { offline: true })
        : await checkOnline(ctx, id);
      if (item === null) {
        err(`cya: no item ${id}`);
        cli.code = 1;
      } else if (o.json === true) json(item);
      else out(renderItem(item, ctx.now()));
    });
}
