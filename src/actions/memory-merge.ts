import { cp, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { Paths } from '../core/types.js';
import { encodeProjectPath, readSessionDirs, type SessionDir } from '../detect/claude-projects.js';

export interface MergePlan {
  target: string | null;
  copies: { from: string; to: string }[];
  indexLines: string[];
}

const INDEX = 'MEMORY.md';

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

const readText = (p: string): Promise<string> =>
  readFile(p, 'utf8').catch((err: unknown) => {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return '';
    throw err;
  });

async function findTarget(mainRepoPath: string, paths: Paths): Promise<string> {
  const sessions = await readSessionDirs(paths);
  const dir =
    sessions.find((s) => s.cwd === mainRepoPath)?.dir ??
    join(paths.projectsDir, encodeProjectPath(mainRepoPath));
  return join(dir, 'memory');
}

function suffixed(rel: string, worktreeName: string, n: number): string {
  const ext = extname(rel);
  const base = rel.slice(0, rel.length - ext.length);
  return `${base}-from-${worktreeName}${n === 1 ? '' : `-${n}`}${ext}`;
}

export async function planMemoryMerge(
  src: SessionDir,
  mainRepoPath: string | null,
  worktreeName: string,
  paths: Paths,
): Promise<MergePlan> {
  if (mainRepoPath === null || !(await exists(mainRepoPath))) {
    return { target: null, copies: [], indexLines: [] };
  }
  const target = await findTarget(mainRepoPath, paths);
  const srcMemory = join(src.dir, 'memory');
  const planned = new Set<string>();
  const renames = new Map<string, string>();
  const copies: MergePlan['copies'] = [];
  for (const rel of src.memoryFiles.filter((f) => f !== INDEX)) {
    let dest = rel;
    if (planned.has(rel) || (await exists(join(target, rel)))) {
      let n = 1;
      do dest = suffixed(rel, worktreeName, n++);
      while (planned.has(dest) || (await exists(join(target, dest))));
      renames.set(rel, dest);
    }
    planned.add(dest);
    copies.push({ from: join(srcMemory, rel), to: join(target, dest) });
  }
  const targetLines = new Set(
    (await readText(join(target, INDEX))).split('\n').map((l) => l.trim()),
  );
  const indexLines: string[] = [];
  for (const raw of (await readText(join(srcMemory, INDEX))).split('\n')) {
    let line = raw.trimEnd();
    if (line.trim() === '') continue;
    for (const [from, to] of renames) {
      line = line.split(`](${from})`).join(`](${to})`).split(`](./${from})`).join(`](${to})`);
    }
    if (!targetLines.has(line.trim()) && !indexLines.includes(line)) indexLines.push(line);
  }
  return { target, copies, indexLines };
}

export async function applyMemoryMerge(plan: MergePlan): Promise<void> {
  if (plan.target === null) return;
  for (const { from, to } of plan.copies) {
    await mkdir(dirname(to), { recursive: true });
    await cp(from, to, { force: false, errorOnExist: true });
  }
  if (plan.indexLines.length === 0) return;
  await mkdir(plan.target, { recursive: true });
  const file = join(plan.target, INDEX);
  const current = await readText(file);
  const sep = current === '' || current.endsWith('\n') ? '' : '\n';
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${current}${sep}${plan.indexLines.join('\n')}\n`);
  await rename(tmp, file);
}
