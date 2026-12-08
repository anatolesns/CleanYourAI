import { createInterface } from 'node:readline/promises';

export interface Prompter {
  confirm(question: string): Promise<boolean>;
  close(): void;
}

// Lines are read through one iterator so input typed ahead is not lost between questions
export function createPrompter(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Prompter {
  const rl = createInterface({ input, output });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async confirm(question) {
      output.write(question);
      const next = await lines.next();
      return next.done !== true && /^y(es)?$/i.test(next.value.trim());
    },
    close: () => rl.close(),
  };
}
