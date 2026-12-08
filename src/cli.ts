#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exitAfter } from './core/exec.js';
import { processInterrupt } from './core/interrupt.js';
import { main } from './cli/main.js';

const entry = process.argv[1];
if (entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => processInterrupt.onSignal(signal));
  }
  const code = await main(process.argv.slice(2), {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    isTTY: process.stdin.isTTY === true,
    env: process.env,
    uid: process.getuid?.() ?? 0,
  });
  // let piped output drain, then leave without waiting for scans the interface left running
  const drained = (s: NodeJS.WriteStream) => new Promise((r) => s.write('', r));
  await Promise.all([drained(process.stdout), drained(process.stderr)]);
  exitAfter(code);
}
