import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import type { GitState, Inspection } from '../../src/git/inspect.js';
import type { ForgeStatus } from '../../src/git/forge.js';
import { worktreeVerdict } from '../../src/verdict/worktree.js';

const now = new Date('2026-12-08T12:00:00Z');
const daysAgo = (d: number): Date => new Date(now.getTime() - d * 24 * 3600 * 1000);

const git = (over: Partial<GitState> = {}): GitState => ({
  mainRepoPath: '/repo',
  remoteUrl: 'git@github.com:o/r.git',
  branch: 'b',
  head: 'abc',
  dirtyCount: 0,
  stashCount: 0,
  remoteBranchesContainingHead: ['origin/b'],
  handmadeIgnored: [],
  lastCommitAt: null,
  trackedLastModified: null,
  ...over,
});

const forge = (state: ForgeStatus['state'] = 'none'): ForgeStatus => ({
  forge: 'github',
  state,
  ref: state === 'open' || state === 'merged' ? '#42' : null,
  url: null,
});

const run = (
  over: {
    git?: GitState | null;
    inspection?: Inspection;
    forge?: ForgeStatus;
    inUse?: boolean;
    lastUsed?: Date | null;
  } = {},
) =>
  worktreeVerdict(
    {
      inspection:
        over.inspection ??
        (over.git === null ? { status: 'gone' } : { status: 'ok', git: over.git ?? git() }),
      forge: over.forge ?? forge(),
      inUse: over.inUse ?? false,
      lastUsed: over.lastUsed === undefined ? daysAgo(9) : over.lastUsed,
    },
    DEFAULT_SETTINGS,
    now,
  );

const status = (r: ReturnType<typeof run>, check: string) =>
  r.evidence.find((e) => e.check === check)?.status;

describe('worktreeVerdict', () => {
  it('safe: clean, on remote, no PR, idle 9d', () => {
    expect(run().verdict).toBe('safe');
  });

  it('check: same but idle 5d', () => {
    const r = run({ lastUsed: daysAgo(5) });
    expect(r.verdict).toBe('check');
    expect(status(r, 'idle')).toBe('fail');
  });

  it('safe: not on remote, PR merged (squash), idle 9d', () => {
    const r = run({
      git: git({ remoteBranchesContainingHead: [] }),
      forge: forge('merged'),
    });
    expect(r.verdict).toBe('safe');
    expect(status(r, 'pushed')).toBe('ok');
  });

  it('check: not on remote, forge unknown', () => {
    const r = run({
      git: git({ remoteBranchesContainingHead: [] }),
      forge: forge('unknown'),
    });
    expect(r.verdict).toBe('check');
    expect(status(r, 'pushed')).toBe('fail');
    expect(status(r, 'review')).toBe('unknown');
  });

  it('keep: on remote, PR open', () => {
    const r = run({ forge: forge('open') });
    expect(r.verdict).toBe('keep');
    expect(status(r, 'review')).toBe('fail');
  });

  it('keep: 1 uncommitted file', () => {
    const r = run({ git: git({ dirtyCount: 1 }) });
    expect(r.verdict).toBe('keep');
    expect(status(r, 'uncommitted')).toBe('fail');
    expect(r.evidence.map((e) => e.check)).toEqual(
      expect.arrayContaining(['stash', 'pushed', 'review', 'handmade-ignored', 'idle', 'in-use']),
    );
  });

  it('keep: 1 stash', () => {
    const r = run({ git: git({ stashCount: 1 }) });
    expect(r.verdict).toBe('keep');
    expect(status(r, 'stash')).toBe('fail');
  });

  it('check: handmade ignored .env', () => {
    const r = run({ git: git({ handmadeIgnored: ['.env'] }) });
    expect(r.verdict).toBe('check');
    expect(status(r, 'handmade-ignored')).toBe('fail');
    expect(r.evidence.find((e) => e.check === 'handmade-ignored')?.entries).toEqual(['.env']);
  });

  it('keep: in use', () => {
    const r = run({ inUse: true });
    expect(r.verdict).toBe('keep');
    expect(status(r, 'in-use')).toBe('fail');
  });

  it('check: git null (repo gone)', () => {
    const r = run({ git: null });
    expect(r.verdict).toBe('check');
    expect(status(r, 'repo')).toBe('fail');
  });

  it('check: git inspection failed is unknown, not a gone repo', () => {
    const r = run({ inspection: { status: 'failed', reason: 'fatal: bad index' } });
    expect(r.verdict).toBe('check');
    expect(r.evidence.find((e) => e.check === 'repo')).toEqual({
      check: 'repo',
      status: 'unknown',
      detail: 'git inspection failed: fatal: bad index',
    });
  });

  it('check: lastUsed null', () => {
    const r = run({ lastUsed: null });
    expect(r.verdict).toBe('check');
    expect(status(r, 'idle')).toBe('unknown');
  });

  it('idle boundary is inclusive at exactly 7d', () => {
    expect(run({ lastUsed: daysAgo(7) }).verdict).toBe('safe');
  });
});

describe('worktreeVerdict review state', () => {
  it('safe: on remote, forge unknown, idle 9d', () => {
    expect(run({ forge: forge('unknown') }).verdict).toBe('safe');
  });
});
