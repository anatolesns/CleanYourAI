import type { Evidence, Settings, Verdict } from '../core/types.js';
import type { ForgeStatus } from '../git/forge.js';
import type { GitState, Inspection } from '../git/inspect.js';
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
      ...(git.handmadeIgnored.length > 0 && { entries: git.handmadeIgnored }),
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

function repoEvidence(inspection: Inspection): Evidence {
  switch (inspection.status) {
    case 'ok':
      return { check: 'repo', status: 'ok', detail: 'origin repository found' };
    case 'gone':
      return { check: 'repo', status: 'fail', detail: 'origin repository not found' };
    case 'failed':
      return {
        check: 'repo',
        status: 'unknown',
        detail: `git inspection failed: ${inspection.reason}`,
      };
  }
}

export function worktreeVerdict(
  f: {
    inspection: Inspection;
    forge: ForgeStatus;
    inUse: boolean;
    inUseBy?: string;
    lastUsed: Date | null;
    locked?: string;
  },
  s: Settings,
  now: Date,
): { verdict: Verdict; evidence: Evidence[] } {
  const idle = idleEvidence(f.lastUsed, s.worktreeDays * 24, now);
  const git = f.inspection.status === 'ok' ? f.inspection.git : null;
  const evidence: Evidence[] = [
    repoEvidence(f.inspection),
    ...(git === null ? [] : gitEvidence(git, f.forge)),
    reviewEvidence(f.forge),
    idle,
    inUseEvidence(f.inUse, f.inUseBy),
    ...(f.locked === undefined
      ? []
      : [
          {
            check: 'locked',
            status: 'fail' as const,
            detail: f.locked === '' ? 'locked' : `locked: ${f.locked}`,
          },
        ]),
  ];

  const keep =
    f.inUse ||
    f.locked !== undefined ||
    f.forge.state === 'open' ||
    (git !== null && (git.dirtyCount > 0 || git.stashCount > 0));
  if (keep) return { verdict: 'keep', evidence };
  return {
    verdict: evidence.every((e) => e.check === 'review' || e.status === 'ok') ? 'safe' : 'check',
    evidence,
  };
}
