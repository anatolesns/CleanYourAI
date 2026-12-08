import { describe, expect, it } from 'vitest';
import {
  agedVerdict,
  formatElapsed,
  formatUsers,
  idleEvidence,
  inUseEvidence,
} from '../../src/verdict/aged.js';

const now = new Date('2026-12-08T12:00:00Z');
const ago = (ms: number): Date => new Date(now.getTime() - ms);
const DAY = 24 * 3600 * 1000;
const HOUR = 3600 * 1000;

describe('agedVerdict', () => {
  it('safe at 31d with 30d threshold', () => {
    expect(
      agedVerdict({ lastUsed: ago(31 * DAY), inUse: false, maxAgeDays: 30 }, now).verdict,
    ).toBe('safe');
  });

  it('check at 29d with 30d threshold', () => {
    expect(
      agedVerdict({ lastUsed: ago(29 * DAY), inUse: false, maxAgeDays: 30 }, now).verdict,
    ).toBe('check');
  });

  it('safe at exactly the threshold', () => {
    expect(
      agedVerdict({ lastUsed: ago(30 * DAY), inUse: false, maxAgeDays: 30 }, now).verdict,
    ).toBe('safe');
  });

  it('keep when in use, even if old', () => {
    const r = agedVerdict({ lastUsed: ago(90 * DAY), inUse: true, maxAgeDays: 30 }, now);
    expect(r.verdict).toBe('keep');
    expect(r.evidence.map((e) => e.check)).toEqual(expect.arrayContaining(['idle', 'in-use']));
  });

  it('maxAgeHours wins over maxAgeDays', () => {
    expect(
      agedVerdict({ lastUsed: ago(2 * HOUR), inUse: false, maxAgeDays: 30, maxAgeHours: 1 }, now)
        .verdict,
    ).toBe('safe');
  });

  it('check when lastUsed is null', () => {
    const r = agedVerdict({ lastUsed: null, inUse: false, maxAgeDays: 30 }, now);
    expect(r.verdict).toBe('check');
    expect(r.evidence.find((e) => e.check === 'idle')?.status).toBe('unknown');
  });
});

describe('inUseEvidence', () => {
  it('names the processes', () => {
    expect(inUseEvidence(true, 'sleep (pid 4)').detail).toBe('in use by sleep (pid 4)');
    expect(inUseEvidence(true).detail).toBe('in use by a running process');
  });
});

describe('formatUsers', () => {
  it('sorts by pid, dedupes and caps at 3', () => {
    const p = (pid: number, name = 'n'): { pid: number; name: string } => ({ pid, name });
    expect(formatUsers([p(9, 'b'), p(2, 'a'), p(9, 'b')])).toBe('a (pid 2), b (pid 9)');
    expect(formatUsers([p(5), p(1), p(4), p(3), p(2)])).toBe(
      'n (pid 1), n (pid 2), n (pid 3), +2 more',
    );
  });
});

describe('formatElapsed', () => {
  it('shows hours under a day, days beyond, hours when asked', () => {
    expect(formatElapsed(3 * HOUR + 59 * 60_000)).toBe('3h');
    expect(formatElapsed(DAY - 1)).toBe('23h');
    expect(formatElapsed(5 * DAY + 3 * HOUR)).toBe('5 d');
    expect(formatElapsed(2 * DAY, 'h')).toBe('48h');
    expect(formatElapsed(-HOUR)).toBe('0h');
  });
});

describe('idleEvidence', () => {
  it('uses the shared age style for the age and the threshold', () => {
    expect(idleEvidence(ago(9 * DAY), 7 * 24, now).detail).toBe('idle 9 d (threshold 7 d)');
    expect(idleEvidence(ago(3 * HOUR), 1, now).detail).toBe('idle 3h (threshold 1h)');
  });
});
