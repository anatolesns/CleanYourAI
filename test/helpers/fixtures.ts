import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { resolvePaths } from '../../src/core/paths.js';
import type { Paths } from '../../src/core/types.js';

const execFileAsync = promisify(execFile);

export async function makeHome(): Promise<{
  env: NodeJS.ProcessEnv;
  paths: Paths;
  cleanup(): Promise<void>;
}> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cya-')));
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    TMPDIR: tmp,
  };
  await mkdir(home, { recursive: true });
  await mkdir(tmp, { recursive: true });
  const paths = resolvePaths(env, process.getuid?.() ?? 0);
  return { env, paths, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const GIT_FIXTURE_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: 'cya',
  GIT_AUTHOR_EMAIL: 'cya@example.com',
  GIT_COMMITTER_NAME: 'cya',
  GIT_COMMITTER_EMAIL: 'cya@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, ...GIT_FIXTURE_ENV },
  });
  return stdout;
}

export async function makeRepo(root: string): Promise<{
  bare: string;
  main: string;
  addWorktree(name: string, opts?: { detached?: boolean; branch?: string }): Promise<string>;
}> {
  const bare = join(root, 'remote.git');
  const main = join(root, 'main');
  await git(root, 'init', '--bare', '-q', '--initial-branch=main', bare);
  await git(root, 'clone', '-q', `file://${bare}`, main);
  await git(main, 'config', 'user.name', 'cya');
  await git(main, 'config', 'user.email', 'cya@example.com');
  await git(main, 'config', 'init.defaultBranch', 'main');
  await git(main, 'checkout', '-q', '-B', 'main');
  await writeFile(join(main, 'README.md'), 'hello\n');
  await git(main, 'add', '.');
  await git(main, 'commit', '-q', '-m', 'init');
  await git(main, 'push', '-q', '-u', 'origin', 'main');
  return {
    bare,
    main,
    async addWorktree(name, opts = {}) {
      const path = join(root, name);
      if (opts.detached) await git(main, 'worktree', 'add', '-q', '--detach', path);
      else await git(main, 'worktree', 'add', '-q', '--no-track', '-b', opts.branch ?? name, path);
      return path;
    },
  };
}
