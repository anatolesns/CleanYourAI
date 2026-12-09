#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exitAfter } from './core/exec.js';
import { exitProcess, listenStopSignals, processInterrupt } from './core/interrupt.js';
import { tolerateClosedTerminal } from './core/streams.js';
import { main } from './cli/main.js';

const entry = process.argv[1];
if (entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  listenStopSignals(process, processInterrupt);
  for (const stream of [process.stdin, process.stdout, process.stderr]) {
    tolerateClosedTerminal(stream);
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
  exitAfter(code, (c) => exitProcess(c, processInterrupt.stoppedBy()));
}
