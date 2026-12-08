import type { Evidence, Item, Settings } from '../core/types.js';

export type Group = 'now' | 'soon' | 'decide' | 'risk' | 'keep';

export type Remedy =
  'check-online' | 'ignore-age' | 'keep-files' | 'mark-rebuildable' | 'show-push' | 'show-process';

export interface Blocker {
  check: string;
  status: 'fail' | 'unknown';
  text: string;
  remedies: Remedy[];
  entries?: string[];
  daysLeft?: number;
}

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;

function idleBlocker(item: Item, e: Evidence, settings: Settings, now: Date): Blocker {
  if (e.status === 'unknown' || item.lastUsed === null) {
    return { check: 'idle', status: 'unknown', text: 'last use unknown', remedies: [] };
  }
  const ageMs = now.getTime() - new Date(item.lastUsed).getTime();
  if (item.kind === 'git-temp') {
    const h = Math.max(0, Math.floor(ageMs / HOUR_MS));
    return {
      check: 'idle',
      status: 'fail',
      text: `used ${h} h ago (threshold 1 h)`,
      remedies: ['ignore-age'],
    };
  }
  const days = item.kind === 'worktree' ? settings.worktreeDays : settings.agedDays;
  return {
    check: 'idle',
    status: 'fail',
    text: `used ${Math.max(0, Math.floor(ageMs / DAY_MS))} d ago (threshold ${days} d)`,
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
        text: `ignored files would be lost: ${entries.join(', ')}`,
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
  const blockers = open.map((e) => toBlocker(item, e, settings, now));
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
