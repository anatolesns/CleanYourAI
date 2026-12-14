import { describe, expect, it } from 'vitest';
import type { Item } from '../../src/core/types.js';
import { displayName, kindLabel, kindText, safeReason } from '../../src/output/describe.js';

const HOME = '/home/me';

const of = (kind: Item['kind'], path: string, extra: Partial<Item> = {}) => ({
  kind,
  path,
  ...extra,
});

describe('kindLabel', () => {
  it('names each Claude folder after what it holds', () => {
    expect(
      kindLabel(of('claude-aged', '/home/me/.claude/shell-snapshots/snapshot-zsh-1-a.sh')),
    ).toBe('shell snapshot');
    expect(kindLabel(of('claude-aged', '/home/me/.claude/file-history/x'))).toBe('edit backup');
    expect(kindLabel(of('claude-aged', '/home/me/.claude/other/x'))).toBe('Claude file');
    expect(kindLabel(of('session-dir', '/home/me/.claude/projects/-a'))).toBe('chat history');
    expect(kindLabel(of('claude-tmp', '/tmp/claude-1000/s'))).toBe('Claude temp');
  });

  it('tells a main clone from a worktree', () => {
    const wt = { repoPath: '/r', remoteUrl: null, branch: 'b', head: 'h' };
    expect(kindLabel(of('worktree', '/w/a', { worktree: wt }))).toBe('worktree');
    expect(kindLabel(of('worktree', '/r', { worktree: wt }))).toBe('git clone');
  });
});

describe('displayName', () => {
  it('shortens a uuid to its first block and keeps the extension', () => {
    const id = 'bba6175f-8c6a-4f7d-80ba-5de3393a005d';
    expect(displayName(of('claude-aged', `/c/file-history/${id}`), HOME)).toBe('bba6175f…');
    expect(displayName(of('claude-aged', `/c/todos/${id}.json`), HOME)).toBe('bba6175f….json');
  });

  it('uses the working directory of a chat history when known', () => {
    const path = '/home/me/.claude/projects/-home-me--agent-worktrees-feat-1';
    expect(
      displayName(of('session-dir', path, { cwd: '/home/me/.agent/worktrees/feat-1' }), HOME),
    ).toBe('feat-1');
    expect(displayName(of('session-dir', path), HOME)).toBe('~/.agent-worktrees-feat-1');
  });

  it('decodes a temp folder named after a path and names git temps after their repo', () => {
    const tmp = '/tmp/claude-1000/-home-me-dev-app';
    expect(displayName(of('claude-tmp', tmp), HOME)).toBe('for ~/dev-app');
    expect(displayName(of('claude-tmp', tmp, { cwd: '/home/me/dev/app' }), HOME)).toBe('for app');
    expect(displayName(of('claude-tmp', '/tmp/claude-1000/s'), HOME)).toBe('s');
    expect(displayName(of('git-temp', '/dev/app/.git/objects/pack/tmp_pack_x'), HOME)).toBe('app');
  });
});

describe('kindText', () => {
  it('explains the item in one line', () => {
    const wt = { repoPath: '/r', remoteUrl: null, branch: 'feat/x', head: 'h' };
    expect(kindText(of('worktree', '/w/a', { worktree: wt }))).toBe(
      'Git worktree: an extra checkout of a repo, branch feat/x',
    );
    expect(kindText(of('git-temp', '/dev/app/.git/objects/pack/tmp_pack_x'))).toBe(
      'Unfinished git download left in /dev/app',
    );
    expect(kindText(of('claude-tmp', '/tmp/claude-1000/x', { cwd: '/dev/app' }))).toBe(
      'Claude Code temp files from work in /dev/app (the project is not touched)',
    );
    expect(kindText(of('session-dir', '/p', { cwd: '/gone' }))).toBe(
      'Claude Code conversations run in /gone',
    );
    expect(kindText(of('session-dir', '/p'))).toBe('Claude Code conversations');
  });
});

describe('safeReason', () => {
  const chats = (verdict: Item['verdict'], extra: Partial<Item> = {}) => ({
    ...of('session-dir', '/p', { cwd: '/home/me/feat-1', ...extra }),
    verdict,
    evidence: extra.evidence ?? [],
  });

  it('says a chat history is safe because its folder was deleted', () => {
    expect(safeReason(chats('safe'))).toBe('that folder was deleted, so these chats are leftovers');
    const memory = { check: 'memory', status: 'ok' as const, detail: '1 memory file' };
    expect(safeReason(chats('safe', { evidence: [memory] }))).toBe(
      'that folder was deleted, so these chats are leftovers (memory is kept)',
    );
  });

  it('gives no reason for other verdicts, kinds or an unknown folder', () => {
    expect(safeReason(chats('keep'))).toBeNull();
    expect(safeReason({ ...chats('safe'), cwd: undefined })).toBeNull();
    expect(safeReason({ ...chats('safe'), kind: 'claude-tmp' })).toBeNull();
  });
});
