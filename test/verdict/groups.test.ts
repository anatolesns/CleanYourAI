import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import type { Evidence, Item } from '../../src/core/types.js';
import { classify } from '../../src/verdict/groups.js';

const now = new Date('2026-12-08T12:00:00Z');
const daysAgo = (d: number): string => new Date(now.getTime() - d * 24 * 3600 * 1000).toISOString();

const ok = (check: string): Evidence => ({ check, status: 'ok', detail: 'fine' });
const bad = (check: string, status: 'fail' | 'unknown' = 'fail', entries?: string[]): Evidence => ({
  check,
  status,
  detail: `${check} detail`,
  ...(entries !== undefined && { entries }),
});

const item = (verdict: Item['verdict'], evidence: Evidence[], over: Partial<Item> = {}): Item => ({
  id: 'x',
  kind: 'worktree',
  path: '/p',
  sizeBytes: 1,
  partialSize: false,
  lastUsed: daysAgo(5),
  verdict,
  evidence,
  ...over,
});

const run = (i: Item) => classify(i, DEFAULT_SETTINGS, now);

describe('classify', () => {
  it('safe -> now', () => {
    const r = run(item('safe', [ok('idle'), ok('pushed')]));
    expect(r).toEqual({ group: 'now', blockers: [] });
  });

  it('idle fail only -> soon with daysLeft', () => {
    const r = run(item('check', [bad('idle'), ok('pushed')]));
    expect(r.group).toBe('soon');
    expect(r.blockers).toEqual([
      {
        check: 'idle',
        status: 'fail',
        text: 'used 5 d ago (threshold 7 d)',
        remedies: ['ignore-age'],
        daysLeft: 2,
      },
    ]);
  });

  it('idle fail + review unknown -> decide', () => {
    const r = run(item('check', [bad('idle'), bad('review', 'unknown')]));
    expect(r.group).toBe('decide');
    expect(r.blockers.map((b) => [b.check, b.remedies])).toEqual([
      ['idle', ['ignore-age']],
      ['review', ['check-online']],
    ]);
    expect(r.blockers[1]?.text).toBe('MR state unknown');
  });

  it('handmade uploads/ and .env -> decide with both remedies', () => {
    const r = run(item('check', [bad('handmade-ignored', 'fail', ['uploads/', '.env'])]));
    expect(r.group).toBe('decide');
    expect(r.blockers[0]).toMatchObject({
      remedies: ['keep-files', 'mark-rebuildable'],
      entries: ['uploads/', '.env'],
      text: 'ignored files would be lost: uploads/, .env',
    });
  });

  it('handmade .env only -> decide with keep-files', () => {
    const r = run(item('check', [bad('handmade-ignored', 'fail', ['.env'])]));
    expect(r.group).toBe('decide');
    expect(r.blockers[0]?.remedies).toEqual(['keep-files']);
  });

  it('pushed fail -> risk with show-push', () => {
    const r = run(item('check', [bad('pushed')]));
    expect(r.group).toBe('risk');
    expect(r.blockers[0]).toMatchObject({
      text: 'commit not on any remote',
      remedies: ['show-push'],
    });
  });

  it('repo unknown -> risk without remedy', () => {
    const r = run(item('check', [bad('repo', 'unknown')]));
    expect(r.group).toBe('risk');
    expect(r.blockers[0]?.remedies).toEqual([]);
  });

  it('idle unknown -> risk', () => {
    const r = run(item('check', [bad('idle', 'unknown')], { lastUsed: null }));
    expect(r.group).toBe('risk');
    expect(r.blockers[0]).toMatchObject({ status: 'unknown', remedies: [] });
    expect(r.blockers[0]?.daysLeft).toBeUndefined();
  });

  it('keep in-use -> keep with show-process', () => {
    const r = run(item('keep', [bad('in-use')]));
    expect(r.group).toBe('keep');
    expect(r.blockers[0]?.remedies).toEqual(['show-process']);
  });

  it('keep uncommitted -> keep without remedy', () => {
    const r = run(item('keep', [bad('uncommitted')]));
    expect(r.group).toBe('keep');
    expect(r.blockers[0]?.remedies).toEqual([]);
  });

  it('uses agedDays for non-worktrees and no daysLeft for git-temp', () => {
    const aged = run(item('check', [bad('idle')], { kind: 'claude-aged', lastUsed: daysAgo(10) }));
    expect(aged.blockers[0]).toMatchObject({ daysLeft: 20 });
    const temp = run(item('check', [bad('idle')], { kind: 'git-temp', lastUsed: daysAgo(0) }));
    expect(temp.blockers[0]?.daysLeft).toBeUndefined();
  });

  it('daysLeft is at least 1', () => {
    const r = run(
      item('check', [bad('idle')], {
        lastUsed: new Date(now.getTime() - 6.99 * 86400000).toISOString(),
      }),
    );
    expect(r.blockers[0]?.daysLeft).toBe(1);
  });
});
