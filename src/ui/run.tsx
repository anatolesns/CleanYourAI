import { render } from 'ink';
import type { Ctx } from '../core/types.js';
import { App } from './components/App.js';

export async function runUi(ctx: Ctx): Promise<number> {
  // Ctrl-C is handled by the clean flow, not by Ink
  const app = render(<App ctx={ctx} />, { exitOnCtrlC: false });
  await app.waitUntilExit();
  return 0;
}
