import { liveGroups } from './exec.js';

export interface Interrupt {
  requested(): boolean;
  critical<T>(fn: () => Promise<T>, label?: string): Promise<T>;
  onSignal(signal: NodeJS.Signals): void;
  // the first signal received, if any
  stoppedBy(): NodeJS.Signals | null;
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
  let first: NodeJS.Signals | null = null;
  let current: string | undefined;
  return {
    requested: () => requested,
    stoppedBy: () => first,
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
      first ??= signal;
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
      io.exit(signalExitCode(signal));
    },
  };
}

// SIGHUP (terminal closed) stops like SIGTERM; any other signal counts as SIGTERM
export function signalExitCode(signal: NodeJS.Signals): number {
  if (signal === 'SIGINT') return 130;
  return signal === 'SIGHUP' ? 129 : 143;
}

export function listenStopSignals(
  target: { on(event: NodeJS.Signals, listener: () => void): unknown },
  interrupt: Interrupt,
): void {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    target.on(signal, () => interrupt.onSignal(signal));
  }
}

export interface Leaving {
  pid: number;
  exit(code: number): void;
  kill(pid: number, signal: NodeJS.Signals): unknown;
  removeAllListeners(event: NodeJS.Signals): unknown;
}

// Node aborts when it resets a terminal that hung up, so after SIGHUP the process ends
// by that signal, as programs do when their terminal closes
export function exitProcess(
  code: number,
  stoppedBy: NodeJS.Signals | null,
  proc: Leaving = process,
): void {
  if (stoppedBy === 'SIGHUP') {
    proc.removeAllListeners('SIGHUP');
    proc.kill(proc.pid, 'SIGHUP');
  }
  proc.exit(code);
}

export const processInterrupt: Interrupt = createInterrupt({
  warn: (text) => void process.stderr.write(`${text}\n`),
  exit: (code) => exitProcess(code, processInterrupt.stoppedBy()),
});
