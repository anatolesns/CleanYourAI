import { render, type RenderOptions } from 'ink';
import { exitAfter } from '../core/exec.js';
import { exitProcess, processInterrupt } from '../core/interrupt.js';
import type { Ctx } from '../core/types.js';
import { App } from './components/App.js';

export async function runUi(
  ctx: Ctx,
  options: Pick<RenderOptions, 'stdin' | 'stdout' | 'patchConsole'> = {},
): Promise<number> {
  // Ctrl-C is handled by the interface, not by Ink
  const app = render(
    <App
      ctx={ctx}
      forceExit={(code, text) => {
        // give the terminal back before leaving
        app.unmount();
        process.stderr.write(`${text}\n`);
        exitAfter(code, (c) => exitProcess(c, processInterrupt.stoppedBy()));
      }}
    />,
    { ...options, exitOnCtrlC: false },
  );
  await app.waitUntilExit();
  return 0;
}
