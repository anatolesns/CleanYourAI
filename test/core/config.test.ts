import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../../src/core/config.js';
import { makeHome } from '../helpers/fixtures.js';

describe('settings', () => {
  let home: Awaited<ReturnType<typeof makeHome>>;
  beforeEach(async () => {
    home = await makeHome();
  });
  afterEach(async () => {
    await home.cleanup();
  });

  it('returns defaults when no config file', async () => {
    expect(await loadSettings(home.paths)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.worktreeDays).toBe(7);
    expect(DEFAULT_SETTINGS.archiveDays).toBe(90);
  });

  it('round-trips and merges partial files over defaults', async () => {
    await saveSettings(home.paths, { ...DEFAULT_SETTINGS, sources: ['/h/.agent/worktrees'] });
    expect((await loadSettings(home.paths)).sources).toEqual(['/h/.agent/worktrees']);
    await writeFile(home.paths.configFile, 'worktreeDays = 3\n');
    expect(await loadSettings(home.paths)).toEqual({ ...DEFAULT_SETTINGS, worktreeDays: 3 });
  });

  it('rejects an invalid config with a readable message', async () => {
    await mkdir(dirname(home.paths.configFile), { recursive: true });
    await writeFile(home.paths.configFile, 'worktreeDays = "x"\n');
    await expect(loadSettings(home.paths)).rejects.toThrow(/worktreeDays/);
  });

  it('rejects a non-string entry in a list key', async () => {
    await mkdir(dirname(home.paths.configFile), { recursive: true });
    await writeFile(home.paths.configFile, 'sources = [1]\n');
    await expect(loadSettings(home.paths)).rejects.toThrow(/sources/);
  });

  it('does not share arrays with DEFAULT_SETTINGS', async () => {
    const loaded = await loadSettings(home.paths);
    loaded.sources.push('/x');
    loaded.rebuildable.push('y');
    expect(DEFAULT_SETTINGS.sources).toEqual([]);
    expect(DEFAULT_SETTINGS.rebuildable).not.toContain('y');
  });
});
