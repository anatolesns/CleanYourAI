import { GIT_ENV } from '../core/exec.js';
import type { RunResult, Runner } from '../core/types.js';

export const git = (run: Runner, dir: string, ...args: string[]): Promise<RunResult> =>
  run('git', ['-C', dir, ...args], { env: GIT_ENV });

export async function gitOk(run: Runner, dir: string, ...args: string[]): Promise<string> {
  const r = await git(run, dir, ...args);
  if (r.code !== 0) {
    const why = r.timedOut ? 'timed out' : r.stderr.trim() || `exit ${String(r.code)}`;
    throw new Error(`git ${args.join(' ')} failed: ${why}`);
  }
  return r.stdout;
}
