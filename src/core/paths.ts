import { join } from 'node:path';
import type { Paths } from './types.js';

export function resolvePaths(env: NodeJS.ProcessEnv, uid: number): Paths {
  const home = env.HOME;
  if (!home) throw new Error('HOME is not set; refusing to resolve relative paths');
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const configHome = env.XDG_CONFIG_HOME || join(home, '.config');
  const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share');
  return {
    home,
    claudeDir,
    projectsDir: join(claudeDir, 'projects'),
    tmpRoots: [env.TMPDIR || '/tmp'],
    uid,
    configFile: join(configHome, 'cleanyourai', 'config.toml'),
    dataDir: join(dataHome, 'cleanyourai'),
  };
}
