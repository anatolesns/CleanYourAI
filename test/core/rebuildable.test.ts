import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings } from '../../src/core/config.js';
import {
  addRebuildable,
  rebuildableWarning,
  removeRebuildable,
  suggestRebuildable,
  validateRebuildable,
} from '../../src/core/rebuildable.js';
import { makeHome } from '../helpers/fixtures.js';

describe('validateRebuildable', () => {
  it.each([
    '',
    '  ',
    '.env',
    '.env.local',
    '/dist',
    'dist/',
    'a/../b',
    '..',
    'a\nb',
    'a\u0000b',
    'config/.env',
    'a/.env.local',
    'a//b',
    './dist',
    'a/./b',
    '*',
    'a?',
    '{a,b}',
    ' dist',
    'dist ',
    '.git',
    'x/.ssh',
    '.aws',
    '.claude',
    'a/memory',
    'x/secrets',
    'my-credentials',
    'cert.pem',
    'id.key',
    'config/.ENV',
    '.GIT',
    'Memory',
    '.kube',
    'keys/id_rsa',
  ])('rejects %j', (p) => {
    expect(validateRebuildable(p)).toEqual(expect.any(String));
  });
  it.each(['playwright-report', '.husky/_', 'test-results'])('accepts %s', (p) => {
    expect(validateRebuildable(p)).toBeNull();
  });
});

describe('rebuildableWarning', () => {
  it('warns for generic names only', () => {
    expect(rebuildableWarning('src')).toBe(
      "warning: 'src' will be treated as rebuildable in every repository",
    );
    expect(rebuildableWarning('a/docs')).not.toBeNull();
    expect(rebuildableWarning('playwright-report')).toBeNull();
  });
});

describe('suggestRebuildable', () => {
  it('suggests the last segment of a folder entry', () => {
    expect(suggestRebuildable('workbench/test-results/')).toBe('test-results');
    expect(suggestRebuildable('dist/')).toBe('dist');
  });
  it('returns null for files and env names', () => {
    expect(suggestRebuildable('notes.md')).toBeNull();
    expect(suggestRebuildable('.env')).toBeNull();
    expect(suggestRebuildable('.env.local/')).toBeNull();
    expect(suggestRebuildable('/')).toBeNull();
  });
});

describe('add/removeRebuildable', () => {
  let home: Awaited<ReturnType<typeof makeHome>>;
  beforeEach(async () => {
    home = await makeHome();
  });
  afterEach(async () => {
    await home.cleanup();
  });

  it('keeps the defaults when adding, and is idempotent', async () => {
    await addRebuildable(home.paths, 'playwright-report');
    const again = await addRebuildable(home.paths, 'playwright-report');
    expect(again.rebuildable).toEqual([...DEFAULT_SETTINGS.rebuildable, 'playwright-report']);
    expect((await loadSettings(home.paths)).rebuildable).toEqual(again.rebuildable);
  });

  it('removes a default by writing the remaining list', async () => {
    const s = await removeRebuildable(home.paths, 'dist');
    expect(s.rebuildable).toContain('.husky/_');
    expect(s.rebuildable).not.toContain('dist');
    expect((await loadSettings(home.paths)).rebuildable).toEqual(s.rebuildable);
  });

  it('rejects an invalid pattern and an absent one', async () => {
    await expect(addRebuildable(home.paths, '.env')).rejects.toThrow();
    await expect(removeRebuildable(home.paths, 'nope')).rejects.toThrow('not a rebuildable');
  });
});
