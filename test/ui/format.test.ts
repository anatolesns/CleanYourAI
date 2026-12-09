import { describe, expect, it } from 'vitest';
import {
  groupLabel,
  progressBar,
  sanitize,
  truncate,
  truncateMiddle,
} from '../../src/ui/format.js';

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
  it('names the reason of the recently used group', () => {
    expect(groupLabel('soon')).toBe('◐ Used recently: safe to delete later');
    expect(groupLabel('risk')).toBe('○ Risky: work could be lost');
  });
});

describe('progressBar', () => {
  it('fills in proportion and never overflows', () => {
    expect(progressBar(0, 4, 8)).toBe('░░░░░░░░');
    expect(progressBar(1, 4, 8)).toBe('██░░░░░░');
    expect(progressBar(9, 4, 8)).toBe('████████');
    expect(progressBar(0, 0, 4)).toBe('░░░░');
  });
});
