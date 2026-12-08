import type { Evidence, Settings, Verdict } from '../core/types.js';
import type { ForgeStatus } from '../git/forge.js';
import type { GitState } from '../git/inspect.js';
import { idleEvidence, inUseEvidence } from './aged.js';

function gitEvidence(git: GitState, forge: ForgeStatus): Evidence[] {
  const onRemote = git.remoteBranchesContainingHead;
  const merged = forge.state === 'merged';
  return [
    {
      check: 'uncommitted',
      status: git.dirtyCount > 0 ? 'fail' : 'ok',
      detail:
        git.dirtyCount > 0
          ? `${git.dirtyCount} uncommitted ${git.dirtyCount === 1 ? 'file' : 'files'}`
          : 'clean',
    },
    {
      check: 'stash',
      status: git.stashCount > 0 ? 'fail' : 'ok',
      detail:
        git.stashCount > 0
          ? `${git.stashCount} stash ${git.stashCount === 1 ? 'entry' : 'entries'}`
          : 'no stash',
    },
    {
      check: 'pushed',
      status: onRemote.length > 0 || merged ? 'ok' : 'fail',
      detail:
        onRemote.length > 0
          ? `on ${onRemote.join(', ')}`
          : merged
            ? 'not on a remote branch, but PR merged'
            : 'not on any remote branch',
    },
    {
      check: 'handmade-ignored',
      status: git.handmadeIgnored.length > 0 ? 'fail' : 'ok',
      detail:
        git.handmadeIgnored.length > 0
          ? `ignored files: ${git.handmadeIgnored.join(', ')}`
          : 'no hand-made ignored files',
    },
  ];
}

function reviewEvidence(forge: ForgeStatus): Evidence {
  const ref = forge.ref === null ? 'PR' : `PR ${forge.ref}`;
  switch (forge.state) {
    case 'open':
      return { check: 'review', status: 'fail', detail: `${ref} open` };
    case 'merged':
      return { check: 'review', status: 'ok', detail: `${ref} merged` };
    case 'closed':
      return { check: 'review', status: 'ok', detail: `${ref} closed` };
    case 'none':
      return { check: 'review', status: 'ok', detail: 'no PR' };
    case 'unknown':
      return { check: 'review', status: 'unknown', detail: 'PR state unknown' };
  }
}

export function worktreeVerdict(
  f: { git: GitState | null; forge: ForgeStatus; inUse: boolean; lastUsed: Date | null },
  s: Settings,
  now: Date,
): { verdict: Verdict; evidence: Evidence[] } {
  const idle = idleEvidence(f.lastUsed, s.worktreeDays * 24, now);
  const evidence: Evidence[] = [
    f.git === null
      ? { check: 'repo', status: 'fail', detail: 'origin repository not found' }
      : { check: 'repo', status: 'ok', detail: 'origin repository found' },
    ...(f.git === null ? [] : gitEvidence(f.git, f.forge)),
    reviewEvidence(f.forge),
    idle,
    inUseEvidence(f.inUse),
  ];

  const keep =
    f.inUse ||
    f.forge.state === 'open' ||
    (f.git !== null && (f.git.dirtyCount > 0 || f.git.stashCount > 0));
  if (keep) return { verdict: 'keep', evidence };
  return {
    verdict: evidence.every((e) => e.check === 'review' || e.status === 'ok') ? 'safe' : 'check',
    evidence,
  };
}
