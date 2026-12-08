import { describe, expect, it } from 'vitest';
import type { Item } from '../../src/core/types.js';
import { pushCommand } from '../../src/verdict/push.js';

const item = (over: Partial<Item> = {}): Item => ({
  id: 'feat-1-abc',
  kind: 'worktree',
  path: '/home/u/work/feat',
  sizeBytes: 1,
  partialSize: false,
  lastUsed: null,
  verdict: 'check',
  evidence: [{ check: 'pushed', status: 'fail', detail: 'not on any remote branch' }],
  worktree: { repoPath: '/r', remoteUrl: null, branch: 'b', head: 'abc' },
  ...over,
});

describe('pushCommand', () => {
  it('pushes the branch', () => {
    expect(pushCommand(item())).toBe("git -C '/home/u/work/feat' push -u origin b");
  });

  it('pushes a rescue ref for a detached HEAD', () => {
    const i = item({ worktree: { repoPath: '/r', remoteUrl: null, branch: null, head: 'abc' } });
    expect(pushCommand(i)).toBe(
      "git -C '/home/u/work/feat' push origin HEAD:refs/heads/cya/rescue/feat-1-abc",
    );
  });

  it('escapes single quotes in the path', () => {
    expect(pushCommand(item({ path: "/h/it's" }))).toBe("git -C '/h/it'\\''s' push -u origin b");
  });

  it('is null when pushed, without evidence or without worktree', () => {
    expect(
      pushCommand(item({ evidence: [{ check: 'pushed', status: 'ok', detail: 'x' }] })),
    ).toBeNull();
    expect(pushCommand(item({ evidence: [] }))).toBeNull();
    expect(pushCommand(item({ kind: 'user-dir', worktree: undefined }))).toBeNull();
  });
});
