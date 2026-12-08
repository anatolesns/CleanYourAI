import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  encodeProjectPath,
  knownRepos,
  readSessionDirs,
} from '../../src/detect/claude-projects.js';
import { makeHome, makeRepo } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function setup() {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  return home;
}

async function transcript(dir: string, name: string, lines: string[], mtime: Date) {
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  await writeFile(file, lines.join('\n') + '\n');
  await utimes(file, mtime, mtime);
}

describe('readSessionDirs', () => {
  it('reads cwd from transcripts, newest first, skipping bad lines', async () => {
    const { paths } = await setup();
    const dir = join(paths.projectsDir, '-h-repo');
    await transcript(dir, 'old.jsonl', ['{"cwd":"/h/old"}'], new Date('2026-01-01'));
    await transcript(
      dir,
      'new.jsonl',
      ['not json', '{"type":"x"}', '{"cwd":"/h/repo"}', '{"cwd":"/h/other"}'],
      new Date('2026-02-01'),
    );
    const [s] = await readSessionDirs(paths);
    expect(s?.dir).toBe(dir);
    expect(s?.cwd).toBe('/h/repo');
    expect(s?.lastActivity).toEqual(new Date('2026-02-01'));
  });

  it('keeps cwd null when transcripts have none', async () => {
    const { paths } = await setup();
    const dir = join(paths.projectsDir, '-h-none');
    await transcript(dir, 'a.jsonl', ['{"type":"x"}', '{"cwd":3}'], new Date('2026-01-01'));
    const [s] = await readSessionDirs(paths);
    expect(s?.cwd).toBeNull();
  });

  it('treats a relative cwd as absent and keeps looking', async () => {
    const { paths } = await setup();
    const dir = join(paths.projectsDir, '-h-rel');
    await transcript(dir, 'old.jsonl', ['{"cwd":"/h/abs"}'], new Date('2026-01-01'));
    await transcript(
      dir,
      'new.jsonl',
      ['{"cwd":"rel/path"}', '{"cwd":"."}'],
      new Date('2026-02-01'),
    );
    const [s] = await readSessionDirs(paths);
    expect(s?.cwd).toBe('/h/abs');
    await transcript(dir, 'old.jsonl', ['{"cwd":"x"}'], new Date('2026-01-01'));
    const [t] = await readSessionDirs(paths);
    expect(t?.cwd).toBeNull();
  });

  it('has null lastActivity without transcripts', async () => {
    const { paths } = await setup();
    await mkdir(join(paths.projectsDir, '-h-empty'), { recursive: true });
    const [s] = await readSessionDirs(paths);
    expect(s?.lastActivity).toBeNull();
    expect(s?.memoryFiles).toEqual([]);
  });

  it('lists memory files recursively, sorted', async () => {
    const { paths } = await setup();
    const mem = join(paths.projectsDir, '-h-mem', 'memory');
    await mkdir(join(mem, 'sub'), { recursive: true });
    await writeFile(join(mem, 'user_role.md'), 'x');
    await writeFile(join(mem, 'MEMORY.md'), 'x');
    await writeFile(join(mem, 'sub', 'a.md'), 'x');
    const [s] = await readSessionDirs(paths);
    expect(s?.memoryFiles).toEqual(['MEMORY.md', 'sub/a.md', 'user_role.md']);
  });

  it('ignores plain files and a missing projects dir', async () => {
    const { paths } = await setup();
    expect(await readSessionDirs(paths)).toEqual([]);
    await mkdir(paths.projectsDir, { recursive: true });
    await writeFile(join(paths.projectsDir, 'stray.txt'), 'x');
    expect(await readSessionDirs(paths)).toEqual([]);
  });
});

describe('encodeProjectPath', () => {
  it('encodes like Claude Code', () => {
    expect(encodeProjectPath('/home/a/.agent/worktrees/x-1')).toBe('-home-a--agent-worktrees-x-1');
    expect(encodeProjectPath('/h/.agent/w')).toBe('-h--agent-w');
  });
});

describe('knownRepos', () => {
  it('keeps existing main repos only, sorted and deduplicated', async () => {
    const { paths } = await setup();
    const root = join(paths.home, 'r');
    await mkdir(root, { recursive: true });
    const repo = await makeRepo(root);
    const wt = await repo.addWorktree('wt');
    const session = (cwd: string | null) => ({
      dir: '/x',
      cwd,
      lastActivity: null,
      memoryFiles: [],
    });
    const result = await knownRepos([
      session(repo.main),
      session(repo.main),
      session(join(root, 'deleted')),
      session(wt),
      session(null),
    ]);
    expect(result).toEqual([repo.main]);
  });
});
