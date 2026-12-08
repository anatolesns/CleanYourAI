import { lutimes, mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectClaudeAged,
  detectClaudeTmp,
  detectGitTemp,
  detectUserSourceDirs,
  isProtected,
} from '../../src/detect/others.js';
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

async function touch(file: string, mtime: Date) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'x');
  for (let p = file; p !== dirname(p) && !['home', 'tmp'].includes(basename(p)); p = dirname(p)) {
    await utimes(p, mtime, mtime);
  }
}

describe('detectClaudeAged', () => {
  it('lists direct entries of the aged folders with the newest mtime inside', async () => {
    const { paths } = await setup();
    const old = new Date('2026-01-01');
    const recent = new Date('2026-03-01');
    await touch(join(paths.claudeDir, 'file-history', 'abc', 'a.txt'), old);
    await touch(join(paths.claudeDir, 'file-history', 'abc', 'sub', 'b.txt'), recent);
    await touch(join(paths.claudeDir, 'debug', 'log.txt'), old);
    await touch(join(paths.claudeDir, 'settings.json'), old);
    await touch(join(paths.claudeDir, 'skills', 's.md'), old);
    const found = await detectClaudeAged(paths);
    const byPath = Object.fromEntries(found.map((c) => [c.path, c]));
    expect(Object.keys(byPath).sort()).toEqual([
      join(paths.claudeDir, 'debug', 'log.txt'),
      join(paths.claudeDir, 'file-history', 'abc'),
    ]);
    const dir = byPath[join(paths.claudeDir, 'file-history', 'abc')];
    expect(dir?.kind).toBe('claude-aged');
    expect(dir?.lastUsed).toEqual(recent);
    expect(byPath[join(paths.claudeDir, 'debug', 'log.txt')]?.lastUsed).toEqual(old);
  });

  it('does not follow symlinks', async () => {
    const { paths } = await setup();
    const outside = join(paths.home, 'outside', 'new.txt');
    await touch(outside, new Date('2026-06-01'));
    const entry = join(paths.claudeDir, 'todos', 'e');
    await touch(join(entry, 'a.txt'), new Date('2026-01-01'));
    await symlink(join(paths.home, 'outside'), join(entry, 'link'));
    const old = new Date('2026-01-01');
    await lutimes(join(entry, 'link'), old, old);
    await utimes(entry, old, old);
    const [c] = await detectClaudeAged(paths);
    expect(c?.lastUsed?.getTime()).toBeLessThan(new Date('2026-06-01').getTime());
  });
});

describe('detectClaudeTmp', () => {
  it('lists claude-<uid> subfolders and claude-named entries owned by uid', async () => {
    const { paths } = await setup();
    const root = paths.tmpRoots[0] ?? '';
    const when = new Date('2026-02-01');
    await touch(join(root, `claude-${paths.uid}`, 'proj1', 'a.txt'), when);
    await touch(join(root, `claude-${paths.uid}`, 'loose.txt'), when);
    await touch(join(root, 'My-Claude-cache', 'a.txt'), when);
    await touch(join(root, 'other', 'a.txt'), when);
    await touch(join(root, 'claude-tmp.log'), when);
    const found = await detectClaudeTmp(paths);
    expect(found.map((c) => c.path).sort()).toEqual(
      [
        join(root, `claude-${paths.uid}`, 'proj1'),
        join(root, 'My-Claude-cache'),
        join(root, 'claude-tmp.log'),
      ].sort(),
    );
    expect(found.every((c) => c.kind === 'claude-tmp')).toBe(true);
    expect(found.find((c) => c.path.endsWith('proj1'))?.lastUsed).toEqual(when);
  });

  it('ignores /tmp entries without claude in the name or owned by another uid', async () => {
    const { paths } = await setup();
    const root = paths.tmpRoots[0] ?? '';
    await touch(join(root, 'claude-x', 'a.txt'), new Date());
    await touch(join(root, 'unrelated', 'a.txt'), new Date());
    expect(await detectClaudeTmp({ ...paths, uid: paths.uid + 1 })).toEqual([]);
    const names = (await detectClaudeTmp(paths)).map((c) => c.path);
    expect(names).toEqual([join(root, 'claude-x')]);
  });

  it('does not treat a symlinked claude-<uid> as a folder to enter', async () => {
    const { paths } = await setup();
    const root = paths.tmpRoots[0] ?? '';
    await touch(join(paths.home, 'elsewhere', 'sub', 'a.txt'), new Date());
    await symlink(join(paths.home, 'elsewhere'), join(root, `claude-${paths.uid}`));
    expect(await detectClaudeTmp(paths)).toEqual([]);
  });
});

describe('detectGitTemp', () => {
  it('finds tmp_pack/obj/idx files under .git/objects only', async () => {
    const { paths } = await setup();
    const { main } = await makeRepo(paths.home);
    const when = new Date('2026-02-01');
    await touch(join(main, '.git', 'objects', 'pack', 'tmp_pack_abc'), when);
    await touch(join(main, '.git', 'objects', 'ab', 'tmp_obj_1'), when);
    await touch(join(main, '.git', 'objects', 'pack', 'tmp_idx_2'), when);
    await touch(join(main, '.git', 'objects', 'pack', 'pack-keep.pack'), when);
    await touch(join(main, '.git', 'tmp_pack_outside'), when);
    const found = await detectGitTemp([main]);
    expect(found.map((c) => c.path).sort()).toEqual([
      join(main, '.git', 'objects', 'ab', 'tmp_obj_1'),
      join(main, '.git', 'objects', 'pack', 'tmp_idx_2'),
      join(main, '.git', 'objects', 'pack', 'tmp_pack_abc'),
    ]);
    expect(
      found.every((c) => c.kind === 'git-temp' && c.lastUsed?.getTime() === when.getTime()),
    ).toBe(true);
  });

  it('skips repos whose .git is not a directory, and missing repos', async () => {
    const { paths } = await setup();
    const { addWorktree } = await makeRepo(paths.home);
    const wt = await addWorktree('wt');
    expect(await detectGitTemp([wt, join(paths.home, 'nope')])).toEqual([]);
  });
});

describe('detectUserSourceDirs', () => {
  it('returns direct subfolders only, as user-dir', async () => {
    const { paths } = await setup();
    const src = join(paths.home, 'src');
    await touch(join(src, 'a', 'f.txt'), new Date('2026-02-01'));
    await touch(join(src, 'b', 'deep', 'f.txt'), new Date('2026-03-01'));
    await touch(join(src, 'file.txt'), new Date());
    const found = await detectUserSourceDirs([src, join(paths.home, 'missing')], paths);
    expect(found.map((c) => c.path)).toEqual([join(src, 'a'), join(src, 'b')]);
    expect(found.every((c) => c.kind === 'user-dir')).toBe(true);
    expect(found[1]?.lastUsed).toEqual(new Date('2026-03-01'));
  });

  it('skips protected folders', async () => {
    const { paths } = await setup();
    await touch(join(paths.claudeDir, 'skills', 's.md'), new Date());
    await mkdir(join(paths.claudeDir, 'plugins'), { recursive: true });
    await mkdir(join(paths.claudeDir, 'other'), { recursive: true });
    const found = await detectUserSourceDirs([paths.claudeDir], paths);
    expect(found.map((c) => c.path)).toEqual([join(paths.claudeDir, 'other')]);
  });
});

describe('isProtected', () => {
  it('protects the listed files and folders', async () => {
    const { paths } = await setup();
    const c = paths.claudeDir;
    for (const p of [
      join(c, 'settings.json'),
      join(c, 'CLAUDE.md'),
      join(c, 'credentials.json'),
      join(paths.home, '.claude.json'),
      join(c, 'skills'),
      join(c, 'skills', 'x', 'y.md'),
      join(c, 'commands', 'a.md'),
      join(c, 'agents'),
      join(c, 'plugins', 'p'),
      join(c, 'projects', 'x', 'memory'),
      join(c, 'projects', 'x', 'memory', 'MEMORY.md'),
      join(paths.home, 'repo', 'memory', 'n.md'),
      c,
      join(c, 'projects'),
      paths.home,
      `${c}/skills/../skills/a`,
    ]) {
      expect(isProtected(paths, p), p).toBe(true);
    }
  });

  it('does not protect other paths', async () => {
    const { paths } = await setup();
    const c = paths.claudeDir;
    for (const p of [
      join(c, 'debug', 'a'),
      join(c, 'projects', 'x'),
      join(c, 'skills-old'),
      join(c, 'sub', 'settings.json'),
      join(paths.home, '.claude.json.bak'),
      join(paths.home, 'memoryfoo', 'a'),
      join(paths.home, 'repo'),
      `${c}-other`,
      join(paths.home, '.agent', 'worktrees', 'x'),
    ]) {
      expect(isProtected(paths, p), p).toBe(false);
    }
  });
});

describe('isProtected through symlinks and cya own folders', () => {
  it('protects a ~/.claude that is a symlink into a dotfiles folder', async () => {
    const { paths } = await setup();
    const real = join(paths.home, 'dotfiles', 'claude');
    await mkdir(join(real, 'skills'), { recursive: true });
    await mkdir(join(real, 'debug'), { recursive: true });
    await symlink(real, paths.claudeDir);
    expect(isProtected(paths, real)).toBe(true);
    expect(isProtected(paths, join(real, 'skills', 'x'))).toBe(true);
    expect(isProtected(paths, join(real, 'settings.json'))).toBe(true);
    expect(isProtected(paths, join(paths.home, 'dotfiles'))).toBe(true);
    expect(isProtected(paths, join(real, 'debug', 'old'))).toBe(false);
    const found = await detectUserSourceDirs([join(paths.home, 'dotfiles')], paths);
    expect(found.map((c) => c.path)).toEqual([]);
  });

  it('protects the cya data and config folders, their parents and contents', async () => {
    const { paths } = await setup();
    const share = join(paths.home, '.local', 'share');
    await mkdir(join(paths.dataDir, 'quarantine'), { recursive: true });
    await mkdir(join(share, 'other-app'), { recursive: true });
    await mkdir(dirname(paths.configFile), { recursive: true });
    for (const p of [
      share,
      paths.dataDir,
      join(paths.dataDir, 'quarantine'),
      dirname(paths.configFile),
      join(paths.home, '.config'),
    ]) {
      expect(isProtected(paths, p), p).toBe(true);
    }
    const found = await detectUserSourceDirs([share], paths);
    expect(found.map((c) => c.path)).toEqual([join(share, 'other-app')]);
  });
});

describe('never returns protected paths', () => {
  it('filters settings.json, skills/ and projects/x/memory', async () => {
    const { paths } = await setup();
    await touch(join(paths.claudeDir, 'settings.json'), new Date());
    await touch(join(paths.claudeDir, 'skills', 'a.md'), new Date());
    await touch(join(paths.claudeDir, 'projects', 'x', 'memory', 'm.md'), new Date());
    await touch(join(paths.home, '.claude-other', 'a.txt'), new Date());
    const found = [
      ...(await detectClaudeAged(paths)),
      ...(await detectUserSourceDirs(
        [paths.home, paths.claudeDir, join(paths.claudeDir, 'projects', 'x')],
        paths,
      )),
    ];
    expect(found.map((c) => c.path)).toEqual([join(paths.home, '.claude-other')]);
  });
});

describe('missing folders', () => {
  it('yield empty lists, not errors', async () => {
    const { paths } = await setup();
    expect(await detectClaudeAged(paths)).toEqual([]);
    expect(await detectClaudeTmp({ ...paths, tmpRoots: [join(paths.home, 'no-tmp')] })).toEqual([]);
    expect(await detectGitTemp([join(paths.home, 'no-repo')])).toEqual([]);
    expect(await detectUserSourceDirs([join(paths.home, 'no-src')], paths)).toEqual([]);
  });
});
