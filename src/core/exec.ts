import { spawn } from 'node:child_process';
import type { Runner } from './types.js';

export const GIT_ENV: NodeJS.ProcessEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
  // Inherited from a git hook or alias, these would point git at another repository
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_COMMON_DIR: undefined,
};

const hasCode = (e: unknown, code: string): boolean =>
  typeof e === 'object' && e !== null && 'code' in e && e.code === code;

const MAX_BUFFER = 64 * 1024 * 1024;

const killGroupOf = (pid: number): boolean => {
  try {
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch {
    // group already gone or not signalable
    return false;
  }
};

// Children run in their own process group: a terminal Ctrl-C does not reach them
const groups = new Set<number>();
export const liveGroups = {
  get size(): number {
    return groups.size;
  },
  killAll(): number {
    return [...groups].filter(killGroupOf).length;
  },
};

// Leaves at once: pending scans would otherwise keep the process alive
export function exitAfter(
  code: number,
  exit: (code: number) => void = (c) => process.exit(c),
): void {
  liveGroups.killAll();
  exit(code);
}

export const run: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let timedOut = false;
    let overflow = false;
    let size = 0;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      // Undefined values are dropped, never passed as the string "undefined"
      env: Object.fromEntries(
        Object.entries({ ...process.env, ...opts.env }).filter(([, v]) => v !== undefined),
      ),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pid = child.pid;
    if (pid !== undefined) groups.add(pid);
    const killGroup = (): void => {
      if (pid !== undefined) killGroupOf(pid);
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
      if (pid !== undefined) groups.delete(pid);
      resolve({ code: null, stdout: '', stderr: '', timedOut, missing: hasCode(e, 'ENOENT') });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pid !== undefined) groups.delete(pid);
      resolve({
        code: overflow ? null : code,
        stdout: text(out),
        stderr: text(err),
        timedOut,
        missing: false,
      });
    });
  });
