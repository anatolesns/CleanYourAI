import { spawn, type ChildProcess } from 'node:child_process';
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/core/exec.js';
import { pathsInUse, processesUsing, tarCreate, tarExtract } from '../../src/platform/linux.js';

let dir: string;
let other: string;
const children: ChildProcess[] = [];

beforeEach(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cya-linux-')));
  dir = join(root, 'dir');
  other = join(root, 'other');
  await mkdir(join(dir, 'sub'), { recursive: true });
  await mkdir(other, { recursive: true });
});

afterEach(async () => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  await rm(join(dir, '..'), { recursive: true, force: true });
});

const waitSpawn = (c: ChildProcess): Promise<void> =>
  new Promise((resolve, reject) => {
    c.once('spawn', () => resolve());
    c.once('error', reject);
  });

describe('pathsInUse', () => {
  it('detects a process whose cwd is inside a candidate', async () => {
    const child = spawn('sleep', ['30'], { cwd: join(dir, 'sub') });
    children.push(child);
    await waitSpawn(child);
    expect(await pathsInUse([dir, other])).toEqual(new Set([dir]));
  });

  it('detects an open file descriptor', async () => {
    const handle = await open(join(dir, 'f'), 'w');
    try {
      const child = spawn('sleep', ['30'], { stdio: ['ignore', handle.fd, 'ignore'] });
      children.push(child);
      await waitSpawn(child);
      expect(await pathsInUse([dir, other])).toEqual(new Set([dir]));
    } finally {
      await handle.close();
    }
  });

  it('does not match a sibling sharing a name prefix', async () => {
    const sibling = `${dir}-2`;
    await mkdir(sibling);
    const child = spawn('sleep', ['30'], { cwd: sibling });
    children.push(child);
    await waitSpawn(child);
    expect(await pathsInUse([dir, sibling])).toEqual(new Set([sibling]));
  });

  it('resolves symlinked candidates', async () => {
    const link = join(dir, '..', 'link');
    await symlink(dir, link);
    const child = spawn('sleep', ['30'], { cwd: dir });
    children.push(child);
    await waitSpawn(child);
    expect(await pathsInUse([link])).toEqual(new Set([link]));
  });

  it('returns an empty set without candidates', async () => {
    expect(await pathsInUse([])).toEqual(new Set());
  });
});

describe('processesUsing', () => {
  it('names the process and its pid, excluding our own', async () => {
    const child = spawn('sleep', ['30'], { cwd: join(dir, 'sub') });
    children.push(child);
    await waitSpawn(child);
    const found = await processesUsing([dir, other]);
    expect(found.get(dir)).toEqual([{ pid: child.pid, name: 'sleep' }]);
    expect(found.has(other)).toBe(false);
  });
});

describe('tar', () => {
  it('round-trips a folder whose name starts with a dash and has spaces', async () => {
    const parent = join(dir, 'parent');
    const arc = join(dir, 'a.tgz');
    await mkdir(join(parent, '-home-x y'), { recursive: true });
    await writeFile(join(parent, '-home-x y', 'a.jsonl'), 'x');
    await tarCreate(run, arc, parent, '-home-x y');
    await rm(join(parent, '-home-x y'), { recursive: true });
    await tarExtract(run, arc, parent);
    expect(await readFile(join(parent, '-home-x y', 'a.jsonl'), 'utf8')).toBe('x');
  });

  it('leaves no partial archive when tarCreate fails', async () => {
    const arc = join(dir, 'a.tgz');
    await expect(tarCreate(run, arc, dir, 'missing')).rejects.toThrow();
    await expect(access(arc)).rejects.toThrow();
  });

  it('throws with the tar stderr on failure', async () => {
    await expect(tarCreate(run, join(dir, 'a.tgz'), dir, 'missing')).rejects.toThrow(
      /failed: tar: \.\/missing/,
    );
    await expect(tarExtract(run, join(dir, 'nope.tgz'), dir)).rejects.toThrow(
      /failed: tar \(child\): .*nope\.tgz/,
    );
  });
});
