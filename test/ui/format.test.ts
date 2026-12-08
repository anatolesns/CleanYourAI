import { describe, expect, it } from 'vitest';
import { groupLabel, sanitize, truncate, truncateMiddle } from '../../src/ui/format.js';
import { item } from './items.js';

describe('truncateMiddle', () => {
  it('keeps the start and the end of a long path within the width', () => {
    const path = '/home/me/.agent/worktrees/feat-3765-c7c2e9';
    const out = truncateMiddle(path, 24);
    expect(out).toHaveLength(24);
    expect(out.startsWith('/home/me/')).toBe(true);
    expect(out.endsWith('feat-3765-c7c2e9')).toBe(false);
    expect(out.endsWith('3765-c7c2e9')).toBe(true);
    expect(out).toContain('…');
  });

  it('leaves a short text alone and survives tiny widths', () => {
    expect(truncateMiddle('/a/b', 24)).toBe('/a/b');
    expect(truncateMiddle('/a/b/c/d', 2)).toHaveLength(2);
    expect(truncateMiddle('abc', 0)).toBe('');
  });
});

describe('truncate with wide characters', () => {
  it('counts display width and never splits a surrogate pair', () => {
    expect(truncate('日本語日本語', 7)).toBe('日本語…');
    expect(truncate('a😀😀😀', 4)).toBe('a😀…');
    expect(truncate('😀😀', 1)).toBe('');
    expect(truncateMiddle('日本語😀日本語', 8)).toBe('日本…語');
    expect(truncateMiddle('😀😀😀😀😀😀', 7)).toBe('😀…😀');
  });
});

describe('truncate', () => {
  it('cuts with an ellipsis inside the width', () => {
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});

describe('sanitize', () => {
  it('replaces C0, DEL and C1 controls and keeps the rest', () => {
    expect(sanitize('a\u001B[2Jb\u0007c\u007Fd\u0085e\u009Ff')).toBe('a?[2Jb?c?d?e?f');
    expect(sanitize('plain é ✗')).toBe('plain é ✗');
  });
});

describe('groupLabel', () => {
  it('gives the days of the soonest item of the soon group as a lower bound', () => {
    const at = (days: number) => ({
      ...item('s', 'soon'),
      blockers: [
        { check: 'idle', status: 'fail' as const, text: 't', remedies: [], daysLeft: days },
      ],
    });
    expect(groupLabel('soon', [at(5), at(2)])).toBe('◐ Safe soon (from 2 d)');
    expect(groupLabel('soon', [at(1)])).toBe('◐ Safe soon (from 1 d)');
    expect(groupLabel('soon', [item('s', 'soon')])).toBe('◐ Safe soon');
    expect(groupLabel('risk', [])).toBe('○ Real risk');
  });
});
