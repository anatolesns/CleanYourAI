import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePaths } from '../../src/core/paths.js';
import type { Paths } from '../../src/core/types.js';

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
