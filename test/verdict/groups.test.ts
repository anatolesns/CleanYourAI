import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import type { Evidence, Item } from '../../src/core/types.js';
import { agedVerdict, GIT_TEMP_HOURS } from '../../src/verdict/aged.js';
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
        text: 'used 5 d ago, cya waits 7 days after last use',
        remedies: ['ignore-age'],
        daysLeft: 2,
      },
    ]);
  });

  it('says "1 day" when cya waits a single day', () => {
    const r = classify(item('check', [bad('idle')]), { ...DEFAULT_SETTINGS, worktreeDays: 1 }, now);
    expect(r.blockers[0]?.text).toBe('used 5 d ago, cya waits 1 day after last use');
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

  it('cwd unknown: blocker text leaves out the folder already shown above', () => {
    const chats = { kind: 'session-dir' as const };
    expect(run(item('check', [bad('cwd', 'unknown')], chats)).blockers[0]?.text).toBe(
      'their folder is not recorded: cannot tell if it was deleted',
    );
    expect(
      run(item('check', [bad('cwd', 'unknown')], { ...chats, cwd: '/home/me/feat-1' })).blockers[0]
        ?.text,
    ).toBe('cannot check if that folder still exists');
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

  it('review unknown: blocker kept on check, dropped on safe and keep', () => {
    expect(run(item('check', [bad('idle'), bad('review', 'unknown')])).blockers).toHaveLength(2);
    expect(run(item('safe', [bad('review', 'unknown')]))).toEqual({ group: 'now', blockers: [] });
    expect(run(item('keep', [bad('uncommitted'), bad('review', 'unknown')])).blockers).toHaveLength(
      1,
    );
  });

  it('git-temp idle fail text uses the detector threshold', () => {
    const r = run(item('check', [bad('idle')], { kind: 'git-temp', lastUsed: daysAgo(0) }));
    expect(r.blockers[0]?.text).toBe('used 0h ago, cya waits 1h after last use');
    const e = agedVerdict(
      { lastUsed: new Date(daysAgo(0)), inUse: false, maxAgeDays: 30, maxAgeHours: GIT_TEMP_HOURS },
      now,
    );
    expect(e.evidence[0]?.detail).toContain('threshold 1h');
  });

  it('git-temp idle unknown -> risk', () => {
    const r = run(item('check', [bad('idle', 'unknown')], { kind: 'git-temp', lastUsed: null }));
    expect(r.group).toBe('risk');
  });

  it('handmade + pushed fail -> risk, keep-files remedy kept', () => {
    const r = run(item('check', [bad('pushed'), bad('handmade-ignored', 'fail', ['.env'])]));
    expect(r.group).toBe('risk');
    expect(r.blockers.flatMap((b) => b.remedies)).toEqual(['show-push', 'keep-files']);
  });

  it('handmade without entries falls back to the evidence detail', () => {
    const r = run(item('check', [bad('handmade-ignored')]));
    expect(r.blockers[0]?.text).toBe('handmade-ignored detail');
  });

  it('keep item with an open PR keeps its review blocker', () => {
    const r = run(item('keep', [{ check: 'review', status: 'fail', detail: 'PR #42 open' }]));
    expect(r.blockers).toEqual([
      { check: 'review', status: 'fail', text: 'PR #42 open', remedies: [] },
    ]);
  });
});
