import { createInterface } from 'node:readline/promises';
import { processInterrupt, type Interrupt } from './core/interrupt.js';

export interface Prompter {
  confirm(question: string): Promise<boolean>;
  close(): void;
}

// Lines are read through one iterator so input typed ahead is not lost between questions
export function createPrompter(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  interrupt: Pick<Interrupt, 'onSignal'> = processInterrupt,
): Prompter {
  const rl = createInterface({ input, output });
  const lines = rl[Symbol.asyncIterator]();
  let cancel = (): void => undefined;
  // In raw mode Ctrl-C reaches readline, not the process: route it to the signal path
  rl.on('SIGINT', () => {
    cancel();
    interrupt.onSignal('SIGINT');
  });
  return {
    async confirm(question) {
      output.write(question);
      const next = await Promise.race([
        lines.next(),
        new Promise<null>((r) => {
          cancel = () => r(null);
        }),
      ]);
      cancel = () => undefined;
      return next !== null && next.done !== true && /^y(es)?$/i.test(next.value.trim());
    },
    close: () => rl.close(),
  };
}
