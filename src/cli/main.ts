import { createRequire } from 'node:module';
import { Command, CommanderError } from 'commander';
import type { Interrupt } from '../core/interrupt.js';
import type { Runner } from '../core/types.js';
import { registerClean } from './commands/clean.js';
import { registerRebuildable } from './commands/rebuildable.js';
import { registerRestorePurge } from './commands/restore-purge.js';
import { registerScanShow } from './commands/scan-show.js';
import { registerSources } from './commands/sources.js';
import { openUi, registerUi } from './commands/ui.js';
import { createCli } from './context.js';

export interface Io {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
  uid?: number;
  now?: () => Date;
  run?: Runner;
  interrupt?: Interrupt;
}

export async function main(argv: string[], io: Io): Promise<number> {
  const cli = createCli(io);

  const program = new Command('cya')
    .description('List and safely clean leftovers from AI coding agents')
    .version(createRequire(import.meta.url)('../../package.json').version)
    .exitOverride()
    .configureOutput({
      writeOut: (s) => void io.stdout.write(s),
      writeErr: (s) => void io.stderr.write(s),
    });

  registerScanShow(program, cli);
  registerClean(program, cli);
  registerRestorePurge(program, cli);
  registerSources(program, cli);
  registerRebuildable(program, cli);
  registerUi(program, cli);

  try {
    if (argv.length === 0) {
      if (cli.interactive()) await openUi(cli);
      else program.outputHelp();
      return cli.code;
    }
    await program.parseAsync(argv, { from: 'user' });
    return cli.code;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode;
    cli.err(`cya: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
