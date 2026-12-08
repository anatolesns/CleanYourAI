import { liveGroups } from './exec.js';

export interface Interrupt {
  requested(): boolean;
  critical<T>(fn: () => Promise<T>, label?: string): Promise<T>;
  onSignal(signal: NodeJS.Signals): void;
}

// A signal during a critical step (a destructive action and its journal) lets it finish;
// a second one, or one outside, kills the running git/tar groups and exits.
// `waitFirst`: the first signal never exits, even outside a step (the interface keeps
// running and the clean loop stops before the next step)
export function createInterrupt(io: {
  warn(text: string): void;
  exit(code: number): void;
  kill?: () => number;
  waitFirst?: boolean;
}): Interrupt {
  let depth = 0;
  let requested = false;
  let current: string | undefined;
  return {
    requested: () => requested,
    async critical(fn, label) {
      const outer = current;
      depth++;
      current = label ?? current;
      try {
        return await fn();
      } finally {
        depth--;
        current = outer;
      }
    },
    onSignal(signal) {
      if ((depth > 0 || io.waitFirst === true) && !requested) {
        requested = true;
        io.warn(
          'cya: interrupted, finishing the current item then stopping (interrupt again to force)',
        );
        return;
      }
      requested = true;
      const killed = (io.kill ?? (() => liveGroups.killAll()))();
      io.warn(
        `cya: interrupted${killed > 0 ? `, stopped ${killed} running command(s)` : ''}${current === undefined ? '' : ` while cleaning ${current}, which may be incomplete`}; the journal lists what was done`,
      );
      io.exit(signal === 'SIGINT' ? 130 : 143);
    },
  };
}

export const processInterrupt = createInterrupt({
  warn: (text) => void process.stderr.write(`${text}\n`),
  exit: (code) => process.exit(code),
});
