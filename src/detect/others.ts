import { realpathSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { ItemKind, Paths } from '../core/types.js';

export interface Candidate {
  kind: ItemKind;
  path: string;
  lastUsed: Date | null;
  // user-dir only: nested git working trees, or the working tree it sits in
  gitTrees?: string[];
  insideGitTree?: string;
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

// Both the given and the real path: a symlink must not bypass the protection
function forms(p: string): string[] {
  const resolved = resolve(p);
  try {
    const real = realpathSync(resolved);
    return real === resolved ? [resolved] : [resolved, real];
  } catch {
    return [resolved];
  }
}

const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir + sep);

export function isProtected(paths: Paths, p: string): boolean {
  const targets = forms(p);
  const matches = (base: string, test: (target: string, b: string) => boolean): boolean =>
    forms(base).some((b) => targets.some((t) => test(t, b)));
  const isAncestor = (t: string, b: string): boolean => within(b, t);
  const guarded = [paths.claudeDir, paths.projectsDir, join(paths.home, '.claude.json')];
  if (guarded.some((g) => matches(g, isAncestor))) return true;
  // cya's own data and config: never scanned, neither as a parent nor from inside
  const own = [paths.dataDir, dirname(paths.configFile)];
  if (own.some((g) => matches(g, (t, b) => within(b, t) || within(t, b)))) return true;
  const claudeDirs = forms(paths.claudeDir);
  if (claudeDirs.some((c) => PROTECTED_FILES.some((f) => targets.includes(join(c, f))))) {
    return true;
  }
  if (
    claudeDirs.some((c) => PROTECTED_DIRS.some((d) => targets.some((t) => within(t, join(c, d)))))
  ) {
    return true;
  }
  return targets.some((t) => t.split(sep).includes('memory'));
}

async function walk(root: string): Promise<{ newest: Date | null; gitTrees: string[] }> {
  const gitTrees: string[] = [];
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat) return { newest: null, gitTrees };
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
        if (basename(path) === '.git') gitTrees.push(dir);
        if (st.mtime > newest) newest = st.mtime;
        if (st.isDirectory()) dirs.push(path);
      }
    }
  }
  return { newest, gitTrees: gitTrees.sort() };
}

async function toCandidates(kind: ItemKind, paths: string[]): Promise<Candidate[]> {
  return Promise.all(
    paths.map(async (path) => ({ kind, path, lastUsed: (await walk(path)).newest })),
  );
}

async function enclosingGitTree(path: string): Promise<string | null> {
  for (let d = dirname(path); ; d = dirname(d)) {
    if ((await lstat(join(d, '.git')).catch(() => null)) !== null) return d;
    if (d === dirname(d)) return null;
  }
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
  return Promise.all(
    found
      .filter((p) => !isProtected(paths, p))
      .sort()
      .map(async (path): Promise<Candidate> => {
        const { newest, gitTrees } = await walk(path);
        const inside = await enclosingGitTree(path);
        return {
          kind: 'user-dir',
          path,
          lastUsed: newest,
          ...(gitTrees.length > 0 && { gitTrees }),
          ...(inside !== null && { insideGitTree: inside }),
        };
      }),
  );
}
