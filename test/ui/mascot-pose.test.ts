import { describe, expect, it } from 'vitest';
import type { Group } from '../../src/core/types.js';
import { mascotPose, moodOf, nextChange } from '../../src/ui/state/mascot.js';
import type { Row } from '../../src/ui/state/rows.js';
import { item } from './items.js';

const group = (g: Group): Row => ({
  kind: 'group',
  group: g,
  bytes: 0,
  count: 0,
  folded: true,
  items: [],
});
const base = {
  mood: 'neutral' as const,
  checking: false,
  start: 0,
  selectedAt: null,
  cleanedAt: null,
};

describe('moodOf', () => {
  it('follows the group of the row under the cursor', () => {
    expect(moodOf(group('now'))).toBe('neutral');
    expect(moodOf(group('soon'))).toBe('sleepy');
    expect(moodOf(group('decide'))).toBe('curious');
    expect(moodOf({ kind: 'item', item: item('r', 'risk') })).toBe('worried');
    expect(
      moodOf({ kind: 'small', group: 'now', count: 0, bytes: 0, folded: true, items: [] }),
    ).toBe('neutral');
    expect(moodOf(group('keep'))).toBe('neutral');
    expect(moodOf({ kind: 'command', command: 'clean' })).toBe('neutral');
    expect(moodOf(undefined)).toBe('neutral');
  });
});

describe('mascotPose', () => {
  it('sways the antenna every 1200 ms, every 400 ms while checking', () => {
    const at = (now: number, checking = false) => mascotPose({ ...base, now, checking }).antenna;
    expect([0, 1200, 2400, 3600, 4800].map((n) => at(n))).toEqual([
      'right',
      'up',
      'left',
      'up',
      'right',
    ]);
    expect([0, 400, 800, 1200].map((n) => at(n, true))).toEqual(['right', 'up', 'left', 'up']);
  });

  it('blinks for 150 ms every 4000 ms', () => {
    const blink = (now: number) => mascotPose({ ...base, now }).blink;
    expect([0, 149, 150, 3999, 4000, 4149, 4150].map(blink)).toEqual([
      true,
      true,
      false,
      false,
      true,
      true,
      false,
    ]);
  });

  it('jumps for 180 ms after a selection, then stays happy until 780 ms', () => {
    const pose = (now: number) => mascotPose({ ...base, mood: 'worried', now, selectedAt: 1000 });
    expect(pose(1000)).toMatchObject({ jump: true, mood: 'happy', blink: false });
    expect(pose(1179)).toMatchObject({ jump: true, mood: 'happy' });
    expect(pose(1180)).toMatchObject({ jump: false, mood: 'happy' });
    expect(pose(1780)).toMatchObject({ jump: false, mood: 'worried' });
  });

  it('stays happy for 2000 ms after a clean', () => {
    const mood = (now: number) => mascotPose({ ...base, now, cleanedAt: 5000 }).mood;
    expect([5000, 6999, 7000].map(mood)).toEqual(['happy', 'happy', 'neutral']);
  });
});

describe('nextChange', () => {
  it('wakes at the next antenna step or blink edge, whichever comes first', () => {
    expect(nextChange({ ...base, now: 0 })).toBe(150);
    expect(nextChange({ ...base, now: 150 })).toBe(1200);
    expect(nextChange({ ...base, now: 3600 })).toBe(4000);
    expect(nextChange({ ...base, now: 130, checking: true })).toBe(150);
    expect(nextChange({ ...base, now: 150, checking: true })).toBe(400);
  });

  it('wakes when a reaction ends', () => {
    expect(nextChange({ ...base, now: 1300, selectedAt: 1200 })).toBe(1380);
    expect(nextChange({ ...base, now: 1900, selectedAt: 1200 })).toBe(1980);
    expect(nextChange({ ...base, now: 1990, cleanedAt: 0 })).toBe(2000);
  });
});
