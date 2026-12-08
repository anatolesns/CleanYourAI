import { readdir, readFile, readlink, realpath, rm } from 'node:fs/promises';
import type { Runner } from '../core/types.js';

const CONCURRENCY = 64;

const safe = async <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

async function procLinks(pid: string): Promise<string[]> {
  const base = `/proc/${pid}`;
  const fds = (await safe(readdir(`${base}/fd`))) ?? [];
  const targets = await Promise.all(
    ['cwd', ...fds.map((fd) => `fd/${fd}`)].map((name) => safe(readlink(`${base}/${name}`))),
  );
  return targets.filter((t): t is string => t !== null);
}

export type ProcessUse = { pid: number; name: string };

export async function processesUsing(candidates: string[]): Promise<Map<string, ProcessUse[]>> {
  const resolved = await Promise.all(
    candidates.map(async (c) => ({ given: c, real: (await safe(realpath(c))) ?? c })),
  );
  const found = new Map<string, ProcessUse[]>();
  if (resolved.length === 0) return found;
  const pids = ((await safe(readdir('/proc'))) ?? []).filter(
    (n) => /^\d+$/.test(n) && n !== String(process.pid),
  );
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < pids.length) {
      const pid = pids[next++] as string;
      const hits = new Set<string>();
      for (const target of await procLinks(pid)) {
        for (const { given, real } of resolved) {
          if (target === real || target.startsWith(`${real}/`)) hits.add(given);
        }
      }
      if (hits.size === 0) continue;
      const name = (await safe(readFile(`/proc/${pid}/comm`, 'utf8')))?.trim() || '?';
      for (const given of hits)
        found.set(given, [...(found.get(given) ?? []), { pid: Number(pid), name }]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pids.length) }, worker));
  return found;
}

export async function pathsInUse(candidates: string[]): Promise<Set<string>> {
  return new Set((await processesUsing(candidates)).keys());
}

async function tar(run: Runner, args: string[], what: string): Promise<void> {
  const r = await run('tar', args, { timeoutMs: 600_000 });
  if (r.code !== 0) {
    const reason = r.missing ? 'tar not found' : r.timedOut ? 'timed out' : r.stderr.trim();
    throw new Error(`${what} failed: ${reason}`);
  }
}

export async function tarCreate(
  run: Runner,
  archive: string,
  parent: string,
  name: string,
): Promise<void> {
  try {
    await tar(run, ['-czf', archive, '-C', parent, '--', `./${name}`], `tar create ${archive}`);
  } catch (e) {
    await rm(archive, { force: true });
    throw e;
  }
}

export const tarExtract = (run: Runner, archive: string, destParent: string): Promise<void> =>
  tar(run, ['-xzf', archive, '-C', destParent], `tar extract ${archive}`);
