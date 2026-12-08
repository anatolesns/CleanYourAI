import { purgeExpired } from '../actions/purge.js';
import { loadSettings } from '../core/config.js';
import { run } from '../core/exec.js';
import { processInterrupt } from '../core/interrupt.js';
import { resolvePaths } from '../core/paths.js';
import type { Ctx } from '../core/types.js';
import type { Io } from './main.js';

export const NO_TTY = 'cya: this command deletes data and needs an interactive terminal to confirm';

export function createCli(io: Io) {
  const out = (text: string): void => void io.stdout.write(`${text}\n`);
  const err = (text: string): void => void io.stderr.write(`${text}\n`);

  async function begin(skipPurge: boolean): Promise<Ctx> {
    const paths = resolvePaths(io.env, io.uid ?? 0);
    const ctx: Ctx = {
      paths,
      settings: await loadSettings(paths),
      now: io.now ?? (() => new Date()),
      run: io.run ?? run,
    };
    if (!skipPurge) for (const w of await purgeExpired(ctx)) err(`cya: warning: ${w}`);
    return ctx;
  }

  return {
    io,
    out,
    err,
    begin,
    json: (value: unknown): void => out(JSON.stringify(value, null, 2)),
    interrupt: io.interrupt ?? processInterrupt,
    interactive: (): boolean => io.isTTY && 'isTTY' in io.stdout && io.stdout.isTTY === true,
    code: 0,
  };
}

export type Cli = ReturnType<typeof createCli>;
