import { describe, expect, it } from 'vitest';
import { resolvePaths } from '../../src/core/paths.js';

describe('resolvePaths', () => {
  it('derives every path from env', () => {
    const p = resolvePaths({ HOME: '/h', TMPDIR: '/t' }, 1000);
    expect(p.claudeDir).toBe('/h/.claude');
    expect(p.projectsDir).toBe('/h/.claude/projects');
    expect(p.configFile).toBe('/h/.config/cleanyourai/config.toml');
    expect(p.dataDir).toBe('/h/.local/share/cleanyourai');
    expect(p.tmpRoots).toEqual(['/t']);
    expect(p.uid).toBe(1000);
    expect(p.home).toBe('/h');
  });

  it('honours CLAUDE_CONFIG_DIR and XDG vars', () => {
    const p = resolvePaths(
      { HOME: '/h', CLAUDE_CONFIG_DIR: '/c', XDG_CONFIG_HOME: '/x', XDG_DATA_HOME: '/d' },
      1000,
    );
    expect(p.claudeDir).toBe('/c');
    expect(p.projectsDir).toBe('/c/projects');
    expect(p.configFile).toBe('/x/cleanyourai/config.toml');
    expect(p.dataDir).toBe('/d/cleanyourai');
    expect(p.tmpRoots).toEqual(['/tmp']);
  });

  it('throws when HOME is unset or empty', () => {
    expect(() => resolvePaths({}, 1000)).toThrow(/HOME/);
    expect(() => resolvePaths({ HOME: '' }, 1000)).toThrow(/HOME/);
  });
});
