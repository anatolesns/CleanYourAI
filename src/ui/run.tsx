import { render, type RenderOptions } from 'ink';
import type { Ctx } from '../core/types.js';
import { App } from './components/App.js';

export async function runUi(
  ctx: Ctx,
  options: Pick<RenderOptions, 'stdin' | 'stdout' | 'patchConsole'> = {},
): Promise<number> {
  // Ctrl-C is handled by the interface, not by Ink
  const app = render(<App ctx={ctx} />, { ...options, exitOnCtrlC: false });
  await app.waitUntilExit();
  return 0;
}
