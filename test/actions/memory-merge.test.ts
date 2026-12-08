import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMemoryMerge, planMemoryMerge } from '../../src/actions/memory-merge.js';
import { encodeProjectPath, readSessionDirs } from '../../src/detect/claude-projects.js';
import { makeHome } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function setup() {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const main = join(home.paths.home, 'main');
  await mkdir(main, { recursive: true });
  const write = async (dir: string, name: string, text: string) => {
    await mkdir(join(dir, 'memory'), { recursive: true });
    await writeFile(join(dir, 'memory', name), text);
  };
  const srcDir = join(home.paths.projectsDir, '-wt');
  await mkdir(srcDir, { recursive: true });
  await writeFile(join(srcDir, 's.jsonl'), `${JSON.stringify({ cwd: '/wt' })}\n`);
  return { paths: home.paths, main, srcDir, write };
}

const loadSrc = async (paths: Parameters<typeof readSessionDirs>[0], dir: string) => {
  const s = (await readSessionDirs(paths)).find((d) => d.dir === dir);
  if (s === undefined) throw new Error('missing');
  return s;
};

describe('memory merge', () => {
  it('merge copies new files and suffixes collisions', async () => {
    const { paths, main, srcDir, write } = await setup();
    const target = join(paths.projectsDir, encodeProjectPath(main));
    await write(target, 'b.md', 'target b');
    await write(srcDir, 'a.md', 'src a');
    await write(srcDir, 'b.md', 'src b');
    await write(srcDir, 'MEMORY.md', '- [a](a.md)\n');
    const plan = await planMemoryMerge(await loadSrc(paths, srcDir), main, 'wt1', paths);
    expect(plan.target).toBe(join(target, 'memory'));
    expect(plan.copies.map((c) => basename(c.to))).toEqual(['a.md', 'b-from-wt1.md']);
    await applyMemoryMerge(plan);
    expect(await readFile(join(target, 'memory', 'b.md'), 'utf8')).toBe('target b');
    expect(await readFile(join(target, 'memory', 'b-from-wt1.md'), 'utf8')).toBe('src b');
    expect(await readFile(join(target, 'memory', 'a.md'), 'utf8')).toBe('src a');
    expect(await readFile(join(srcDir, 'memory', 'b.md'), 'utf8')).toBe('src b');
  });

  it('merge appends only missing index lines and rewrites renamed links', async () => {
    const { paths, main, srcDir, write } = await setup();
    const target = join(paths.projectsDir, encodeProjectPath(main));
    await write(target, 'b.md', 'target b');
    await write(target, 'MEMORY.md', '- [b](b.md) - mine\n- [c](c.md)');
    await write(srcDir, 'b.md', 'src b');
    await write(srcDir, 'c.md', 'src c');
    await write(srcDir, 'MEMORY.md', '- [b](b.md) - theirs\n- [c](c.md)\n\n- [d](d.md)\n');
    const plan = await planMemoryMerge(await loadSrc(paths, srcDir), main, 'wt1', paths);
    expect(plan.indexLines).toEqual(['- [b](b-from-wt1.md) - theirs', '- [d](d.md)']);
    expect(plan.copies.map((c) => basename(c.to))).toEqual(['b-from-wt1.md', 'c.md']);
    await applyMemoryMerge(plan);
    expect(await readFile(join(target, 'memory', 'MEMORY.md'), 'utf8')).toBe(
      '- [b](b.md) - mine\n- [c](c.md)\n- [b](b-from-wt1.md) - theirs\n- [d](d.md)\n',
    );
  });

  it('uses the sessions dir whose cwd is the main repo and creates memory if missing', async () => {
    const { paths, main, srcDir, write } = await setup();
    const other = join(paths.projectsDir, '-weird-name');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 's.jsonl'), `${JSON.stringify({ cwd: main })}\n`);
    await write(srcDir, 'a.md', 'src a');
    const plan = await planMemoryMerge(await loadSrc(paths, srcDir), main, 'wt1', paths);
    expect(plan.target).toBe(join(other, 'memory'));
    await applyMemoryMerge(plan);
    expect(await readFile(join(other, 'memory', 'a.md'), 'utf8')).toBe('src a');
  });

  it('no main repo -> target null', async () => {
    const { paths, main, srcDir, write } = await setup();
    await write(srcDir, 'a.md', 'x');
    const src = await loadSrc(paths, srcDir);
    expect((await planMemoryMerge(src, null, 'wt1', paths)).target).toBeNull();
    const gone = await planMemoryMerge(src, join(main, 'gone'), 'wt1', paths);
    expect(gone).toEqual({ target: null, copies: [], indexLines: [] });
    await applyMemoryMerge(gone);
  });

  it('uses -2 suffixes, never plans two copies to one destination, rewrites ./ links', async () => {
    const { paths, main, srcDir, write } = await setup();
    const target = join(paths.projectsDir, encodeProjectPath(main));
    await write(target, 'b.md', 't');
    await write(target, 'b-from-wt1.md', 't');
    await write(srcDir, 'b.md', 's');
    await write(srcDir, 'MEMORY.md', '- [b](./b.md)\n');
    const plan = await planMemoryMerge(await loadSrc(paths, srcDir), main, 'wt1', paths);
    expect(plan.copies.map((c) => basename(c.to))).toEqual(['b-from-wt1-2.md']);
    expect(plan.indexLines).toEqual(['- [b](b-from-wt1-2.md)']);

    await write(srcDir, 'b-from-wt1-2.md', 's2');
    const again = await planMemoryMerge(await loadSrc(paths, srcDir), main, 'wt1', paths);
    const dests = again.copies.map((c) => basename(c.to));
    expect(new Set(dests).size).toBe(dests.length);
  });

  it.skipIf(process.getuid?.() === 0)(
    'an unreadable target MEMORY.md aborts and stays unchanged',
    async () => {
      const { paths, main, srcDir, write } = await setup();
      const target = join(paths.projectsDir, encodeProjectPath(main));
      await write(target, 'MEMORY.md', '- keep me\n');
      await write(srcDir, 'MEMORY.md', '- [n](n.md)\n');
      await write(srcDir, 'n.md', 'n');
      const src = await loadSrc(paths, srcDir);
      const file = join(target, 'memory', 'MEMORY.md');
      await chmod(file, 0o000);
      try {
        await expect(planMemoryMerge(src, main, 'wt1', paths)).rejects.toThrow();
        await expect(
          applyMemoryMerge({ target: join(target, 'memory'), copies: [], indexLines: ['- x'] }),
        ).rejects.toThrow();
      } finally {
        await chmod(file, 0o644);
      }
      expect(await readFile(file, 'utf8')).toBe('- keep me\n');
    },
  );
});
