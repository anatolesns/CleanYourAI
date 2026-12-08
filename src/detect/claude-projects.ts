import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Paths } from '../core/types.js';

export interface SessionDir {
  dir: string;
  cwd: string | null;
  lastActivity: Date | null;
  memoryFiles: string[];
}

export function encodeProjectPath(p: string): string {
  return p.replace(/[^A-Za-z0-9]/g, '-');
}

async function firstCwd(file: string): Promise<string | null> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null && 'cwd' in parsed) {
          if (typeof parsed.cwd === 'string' && isAbsolute(parsed.cwd)) return parsed.cwd;
        }
      } catch {
        // skip unparseable lines
      }
    }
  } catch {
    // unreadable transcript
  } finally {
    lines.close();
    stream.destroy();
  }
  return null;
}

async function listMemory(root: string, rel = ''): Promise<string[]> {
  const entries = await readdir(join(root, rel), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const path = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...(await listMemory(root, path)));
    else out.push(path);
  }
  return out.sort();
}

async function readSessionDir(dir: string): Promise<SessionDir> {
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.jsonl'));
  const files = (
    await Promise.all(
      names.map(async (n) => {
        const file = join(dir, n);
        const s = await stat(file).catch(() => null);
        return s?.isFile() ? { file, mtime: s.mtime } : null;
      }),
    )
  )
    .filter((f) => f !== null)
    .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
  let cwd: string | null = null;
  for (const f of files) {
    cwd = await firstCwd(f.file);
    if (cwd !== null) break;
  }
  return {
    dir,
    cwd,
    lastActivity: files[0]?.mtime ?? null,
    memoryFiles: await listMemory(join(dir, 'memory')),
  };
}

export async function readSessionDirs(paths: Paths): Promise<SessionDir[]> {
  const entries = await readdir(paths.projectsDir, { withFileTypes: true }).catch(() => []);
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => join(paths.projectsDir, e.name));
  return Promise.all(dirs.sort().map(readSessionDir));
}

export async function knownRepos(sessions: SessionDir[]): Promise<string[]> {
  const cwds = new Set(sessions.flatMap((s) => (s.cwd === null ? [] : [s.cwd])));
  const checks = await Promise.all(
    [...cwds].map(async (cwd) =>
      (await stat(join(cwd, '.git')).catch(() => null))?.isDirectory() ? cwd : null,
    ),
  );
  return checks.filter((c) => c !== null).sort();
}
