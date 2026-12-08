import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createPrompter } from '../src/prompt.js';

// A terminal-like output puts readline in terminal mode, where Ctrl-C is a keypress
function terminal() {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { isTTY: true });
  output.resume();
  const signals: NodeJS.Signals[] = [];
  const prompter = createPrompter(input, output, { onSignal: (s) => signals.push(s) });
  return { input, prompter, signals };
}

describe('prompter', () => {
  it('Ctrl-C on a pending question interrupts and answers no', async () => {
    const { input, prompter, signals } = terminal();
    const answer = prompter.confirm('Proceed? [y/N] ');
    input.write('\x03');
    expect(await answer).toBe(false);
    expect(signals).toEqual(['SIGINT']);
    prompter.close();
  });

  it('Ctrl-C with no question pending still interrupts', async () => {
    const { input, prompter, signals } = terminal();
    input.write('y\r');
    expect(await prompter.confirm('Proceed? [y/N] ')).toBe(true);
    input.write('\x03');
    await new Promise((r) => setImmediate(r));
    expect(signals).toEqual(['SIGINT']);
    prompter.close();
  });
});
