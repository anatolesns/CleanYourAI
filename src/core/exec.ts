import { spawn } from 'node:child_process';
import type { Runner } from './types.js';

export const GIT_ENV: NodeJS.ProcessEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
};

const hasCode = (e: unknown, code: string): boolean =>
  typeof e === 'object' && e !== null && 'code' in e && e.code === code;

const MAX_BUFFER = 64 * 1024 * 1024;

export const run: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let timedOut = false;
    let overflow = false;
    let size = 0;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killGroup = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // group already gone or not signalable
      }
    };
    const collect =
      (into: Buffer[]) =>
      (chunk: Buffer): void => {
        if (overflow) return;
        size += chunk.length;
        if (size > MAX_BUFFER) {
          overflow = true;
          killGroup();
          return;
        }
        into.push(chunk);
      };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, opts.timeoutMs ?? 30_000);
    const text = (b: Buffer[]): string => Buffer.concat(b).toString('utf8');
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout: '', stderr: '', timedOut, missing: hasCode(e, 'ENOENT') });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code: overflow ? null : code,
        stdout: text(out),
        stderr: text(err),
        timedOut,
        missing: false,
      });
    });
  });
