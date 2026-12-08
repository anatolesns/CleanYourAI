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

const withBranch = (branch: string | null, path = '/home/u/work/feat'): Item =>
  item({ path, worktree: { repoPath: '/r', remoteUrl: null, branch, head: 'abc' } });

describe('pushCommand', () => {
  it('pushes HEAD to the branch with a quoted refspec', () => {
    expect(pushCommand(item())).toBe(
      "git -C '/home/u/work/feat' push -u origin 'HEAD:refs/heads/b'",
    );
  });

  it('pushes a rescue ref for a detached HEAD', () => {
    expect(pushCommand(withBranch(null))).toBe(
      "git -C '/home/u/work/feat' push origin 'HEAD:refs/heads/cya/rescue/feat-1-abc'",
    );
  });

  it('escapes single quotes in the path and branch', () => {
    expect(pushCommand(withBranch("it's", "/h/it's"))).toBe(
      "git -C '/h/it'\\''s' push -u origin 'HEAD:refs/heads/it'\\''s'",
    );
  });

  it.each([
    ['a space', 'a b', "'HEAD:refs/heads/a b'"],
    ['a substitution', '$(rm -rf x)', "'HEAD:refs/heads/$(rm -rf x)'"],
    ['a leading dash', '-f', "'HEAD:refs/heads/-f'"],
    ['a leading plus', '+foo', "'HEAD:refs/heads/+foo'"],
  ])('keeps a branch with %s inside one quoted refspec', (_n, branch, refspec) => {
    expect(pushCommand(withBranch(branch))).toBe(
      `git -C '/home/u/work/feat' push -u origin ${refspec}`,
    );
  });

  it('replaces control characters with ?', () => {
    expect(pushCommand(withBranch('a\nb', '/h/\u001b[31m'))).toBe(
      "git -C '/h/?[31m' push -u origin 'HEAD:refs/heads/a?b'",
    );
  });

  it('replaces C1 control characters such as CSI (U+009B) with ?', () => {
    expect(pushCommand(withBranch('a\u009bb', '/h/\u0085x'))).toBe(
      "git -C '/h/?x' push -u origin 'HEAD:refs/heads/a?b'",
    );
  });

  it('is null when pushed, without evidence or without worktree', () => {
    expect(
      pushCommand(item({ evidence: [{ check: 'pushed', status: 'ok', detail: 'x' }] })),
    ).toBeNull();
    expect(pushCommand(item({ evidence: [] }))).toBeNull();
    expect(pushCommand(item({ kind: 'user-dir', worktree: undefined }))).toBeNull();
  });
});
