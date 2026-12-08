import type { Evidence, Verdict } from '../core/types.js';

const HOUR_MS = 3600 * 1000;

export const GIT_TEMP_HOURS = 1;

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

export function inUseEvidence(inUse: boolean): Evidence {
  return {
    check: 'in-use',
    status: inUse ? 'fail' : 'ok',
    detail: inUse ? 'in use by a running process' : 'not in use',
  };
}

export function agedVerdict(
  f: { lastUsed: Date | null; inUse: boolean; maxAgeDays: number; maxAgeHours?: number },
  now: Date,
): { verdict: Verdict; evidence: Evidence[] } {
  const idle = idleEvidence(f.lastUsed, f.maxAgeHours ?? f.maxAgeDays * 24, now);
  const evidence = [idle, inUseEvidence(f.inUse)];
  if (f.inUse) return { verdict: 'keep', evidence };
  return { verdict: idle.status === 'ok' ? 'safe' : 'check', evidence };
}
