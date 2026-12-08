import type { Command } from 'commander';
import type { Cli } from '../context.js';

export async function openUi(cli: Cli): Promise<void> {
  const ctx = await cli.begin(false);
  const { runUi } = await import('../../ui/run.js');
  cli.code = await runUi(ctx);
}

export function registerUi(program: Command, cli: Cli): void {
  program
    .command('ui')
    .description('Open the full-screen interface')
    .action(async () => {
      if (!cli.interactive()) {
        cli.err('cya: the interface needs an interactive terminal');
        cli.code = 2;
        return;
      }
      await openUi(cli);
    });
}
