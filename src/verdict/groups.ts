import type { Blocker, Evidence, Group, Item, Settings } from '../core/types.js';
import { GIT_TEMP_HOURS, formatElapsed } from './aged.js';

const DAY_MS = 24 * 3600 * 1000;

function idleBlocker(item: Item, e: Evidence, settings: Settings, now: Date): Blocker {
  if (e.status === 'unknown' || item.lastUsed === null) {
    return { check: 'idle', status: 'unknown', text: 'last use unknown', remedies: [] };
  }
  const ageMs = now.getTime() - new Date(item.lastUsed).getTime();
  if (item.kind === 'git-temp') {
    return {
      check: 'idle',
      status: 'fail',
      text: `used ${formatElapsed(ageMs, 'h')} ago, cya waits ${GIT_TEMP_HOURS}h after last use`,
      remedies: ['ignore-age'],
    };
  }
  const days = item.kind === 'worktree' ? settings.worktreeDays : settings.agedDays;
  return {
    check: 'idle',
    status: 'fail',
    text: `used ${formatElapsed(ageMs)} ago, cya waits ${days} ${days === 1 ? 'day' : 'days'} after last use`,
    remedies: ['ignore-age'],
    daysLeft: Math.max(1, Math.ceil((days * DAY_MS - ageMs) / DAY_MS)),
  };
}

function toBlocker(item: Item, e: Evidence, settings: Settings, now: Date): Blocker {
  const status = e.status === 'unknown' ? 'unknown' : 'fail';
  switch (e.check) {
    case 'idle':
      return idleBlocker(item, e, settings, now);
    case 'handmade-ignored': {
      const entries = e.entries ?? [];
      return {
        check: e.check,
        status,
        text: entries.length > 0 ? `ignored files would be lost: ${entries.join(', ')}` : e.detail,
        remedies: entries.some((x) => x.endsWith('/'))
          ? ['keep-files', 'mark-rebuildable']
          : ['keep-files'],
        entries,
      };
    }
    case 'pushed':
      return { check: e.check, status, text: 'commit not on any remote', remedies: ['show-push'] };
    case 'review':
      return status === 'unknown'
        ? { check: e.check, status, text: 'MR state unknown', remedies: ['check-online'] }
        : { check: e.check, status, text: e.detail, remedies: [] };
    case 'in-use':
      return { check: e.check, status, text: e.detail, remedies: ['show-process'] };
    // The folder is already on the line above, in the item description
    case 'cwd':
      return {
        check: e.check,
        status,
        text:
          item.cwd === undefined
            ? 'their folder is not recorded: cannot tell if it was deleted'
            : 'cannot check if that folder still exists',
        remedies: [],
      };
    default:
      return { check: e.check, status, text: e.detail, remedies: [] };
  }
}

export function classify(
  item: Item,
  settings: Settings,
  now: Date,
): { group: Group; blockers: Blocker[] } {
  const open = item.evidence.filter((e) => e.status !== 'ok');
  const blockers = open
    .filter((e) => !(e.check === 'review' && e.status === 'unknown' && item.verdict !== 'check'))
    .map((e) => toBlocker(item, e, settings, now));
  if (item.verdict === 'safe') return { group: 'now', blockers };
  if (item.verdict === 'keep') return { group: 'keep', blockers };
  if (open.length === 1 && open[0]?.check === 'idle' && open[0].status === 'fail') {
    return { group: 'soon', blockers };
  }
  const decidable = open.every(
    (e) =>
      (e.check === 'idle' && e.status === 'fail') ||
      e.check === 'handmade-ignored' ||
      e.check === 'git-trees' ||
      (e.check === 'review' && e.status === 'unknown'),
  );
  return { group: decidable ? 'decide' : 'risk', blockers };
}
