import type { Evidence, Verdict } from '../core/types.js';

const HOUR_MS = 3600 * 1000;

export const GIT_TEMP_HOURS = 1;

// `5h` under a day or when hours are asked, `3 d` beyond
export function formatElapsed(ms: number, unit: 'h' | 'd' = ms < 24 * HOUR_MS ? 'h' : 'd'): string {
  const hours = Math.max(0, Math.floor(ms / HOUR_MS));
  return unit === 'h' ? `${hours}h` : `${Math.floor(hours / 24)} d`;
}

export function idleEvidence(lastUsed: Date | null, thresholdHours: number, now: Date): Evidence {
  const label = thresholdHours % 24 === 0 ? `${thresholdHours / 24}d` : `${thresholdHours}h`;
  if (lastUsed === null) {
    return { check: 'idle', status: 'unknown', detail: 'last use unknown' };
  }
  const ageHours = (now.getTime() - lastUsed.getTime()) / HOUR_MS;
  const age = ageHours >= 24 ? `${Math.floor(ageHours / 24)}d` : `${Math.floor(ageHours)}h`;
  return {
    check: 'idle',
    status: ageHours >= thresholdHours ? 'ok' : 'fail',
    detail: `idle ${age} (threshold ${label})`,
  };
}

const MAX_SHOWN = 3;

export function formatUsers(users: { pid: number; name: string }[]): string {
  const sorted = [...new Map(users.map((u) => [u.pid, u])).values()].sort((a, b) => a.pid - b.pid);
  const shown = sorted.slice(0, MAX_SHOWN).map((u) => `${u.name} (pid ${u.pid})`);
  if (sorted.length > MAX_SHOWN) shown.push(`+${sorted.length - MAX_SHOWN} more`);
  return shown.join(', ');
}

export function inUseEvidence(inUse: boolean, by?: string): Evidence {
  return {
    check: 'in-use',
    status: inUse ? 'fail' : 'ok',
    detail: inUse ? `in use by ${by ?? 'a running process'}` : 'not in use',
  };
}

export function agedVerdict(
  f: {
    lastUsed: Date | null;
    inUse: boolean;
    inUseBy?: string;
    maxAgeDays: number;
    maxAgeHours?: number;
  },
  now: Date,
): { verdict: Verdict; evidence: Evidence[] } {
  const idle = idleEvidence(f.lastUsed, f.maxAgeHours ?? f.maxAgeDays * 24, now);
  const evidence = [idle, inUseEvidence(f.inUse, f.inUseBy)];
  if (f.inUse) return { verdict: 'keep', evidence };
  return { verdict: idle.status === 'ok' ? 'safe' : 'check', evidence };
}
