import { describe, expect, it } from 'vitest';
import { itemId } from '../../src/core/ids.js';

describe('itemId', () => {
  it('is stable and kind-scoped', () => {
    expect(itemId('worktree', '/a')).toBe(itemId('worktree', '/a'));
    expect(itemId('worktree', '/a')).not.toBe(itemId('user-dir', '/a'));
    expect(itemId('worktree', '/a')).not.toBe(itemId('worktree', '/b'));
    expect(itemId('worktree', '/a')).toMatch(/^[0-9a-f]{7}$/);
  });
});
