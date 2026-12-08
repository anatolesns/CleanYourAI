import { describe, expect, it } from 'vitest';
import { agedVerdict } from '../../src/verdict/aged.js';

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
