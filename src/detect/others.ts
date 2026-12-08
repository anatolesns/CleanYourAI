import { lstat, readdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { ItemKind, Paths } from '../core/types.js';

export interface Candidate {
  kind: ItemKind;
  path: string;
  lastUsed: Date | null;
}

const MAX_CONCURRENT = 32;
const AGED_FOLDERS = [
  'file-history',
  'shell-snapshots',
  'debug',
  'todos',
  'paste-cache',
  'session-env',
];
const PROTECTED_FILES = ['settings.json', 'CLAUDE.md', 'credentials.json'];
const PROTECTED_DIRS = ['skills', 'commands', 'agents', 'plugins'];
const GIT_TEMP_NAME = /^tmp_(pack|obj|idx)_/;

export function isProtected(paths: Paths, p: string): boolean {
  const target = resolve(p);
  const claudeDir = resolve(paths.claudeDir);
  const guarded = [claudeDir, resolve(paths.projectsDir), resolve(paths.home, '.claude.json')];
  if (guarded.some((g) => g === target || g.startsWith(target + sep))) return true;
  if (PROTECTED_FILES.some((f) => target === join(claudeDir, f))) return true;
  if (
    PROTECTED_DIRS.some((d) => {
      const dir = join(claudeDir, d);
      return target === dir || target.startsWith(dir + sep);
    })
  ) {
    return true;
  }
  return target.split(sep).includes('memory');
}

async function newestMtime(root: string): Promise<Date | null> {
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat) return null;
  let newest = rootStat.mtime;
  const dirs = rootStat.isDirectory() ? [root] : [];
  for (let dir = dirs.pop(); dir !== undefined; dir = dirs.pop()) {
    const names = await readdir(dir).catch(() => []);
    for (let i = 0; i < names.length; i += MAX_CONCURRENT) {
      const chunk = names.slice(i, i + MAX_CONCURRENT).map((n) => join(dir, n));
      const stats = await Promise.all(
        chunk.map(async (path) => ({ path, st: await lstat(path).catch(() => null) })),
      );
      for (const { path, st } of stats) {
        if (!st) continue;
        if (st.mtime > newest) newest = st.mtime;
        if (st.isDirectory()) dirs.push(path);
      }
    }
  }
  return newest;
}

async function toCandidates(kind: ItemKind, paths: string[]): Promise<Candidate[]> {
  return Promise.all(
    paths.map(async (path) => ({ kind, path, lastUsed: await newestMtime(path) })),
  );
}

async function childNames(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [])).sort();
}

export async function detectClaudeAged(paths: Paths): Promise<Candidate[]> {
  const found = await Promise.all(
    AGED_FOLDERS.map(async (folder) => {
      const dir = join(paths.claudeDir, folder);
      return (await childNames(dir)).map((n) => join(dir, n));
    }),
  );
  const unprotected = found.flat().filter((p) => !isProtected(paths, p));
  return toCandidates('claude-aged', unprotected);
}

export async function detectClaudeTmp(paths: Paths): Promise<Candidate[]> {
  const own = `claude-${paths.uid}`;
  const found: string[] = [];
  for (const root of paths.tmpRoots) {
    for (const name of await childNames(root)) {
      const path = join(root, name);
      const st = await lstat(path).catch(() => null);
      if (st?.uid !== paths.uid) continue;
      if (name === own) {
        if (!st.isDirectory()) continue;
        for (const sub of await childNames(path)) {
          const subPath = join(path, sub);
          const subStat = await lstat(subPath).catch(() => null);
          if (subStat?.isDirectory() && subStat.uid === paths.uid) found.push(subPath);
        }
      } else if (name.toLowerCase().includes('claude')) {
        found.push(path);
      }
    }
  }
  return toCandidates('claude-tmp', found);
}

async function findGitTemp(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return findGitTemp(path);
      return e.isFile() && GIT_TEMP_NAME.test(e.name) ? [path] : [];
    }),
  );
  return nested.flat();
}

export async function detectGitTemp(repos: string[]): Promise<Candidate[]> {
  const found: string[] = [];
  for (const repo of repos) {
    const gitDir = join(repo, '.git');
    if (!(await lstat(gitDir).catch(() => null))?.isDirectory()) continue;
    found.push(...(await findGitTemp(join(gitDir, 'objects'))));
  }
  return toCandidates('git-temp', found.sort());
}

export async function detectUserSourceDirs(sources: string[], paths: Paths): Promise<Candidate[]> {
  const found: string[] = [];
  for (const source of sources) {
    const entries = await readdir(source, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory()) found.push(join(source, e.name));
    }
  }
  return toCandidates('user-dir', found.filter((p) => !isProtected(paths, p)).sort());
}
