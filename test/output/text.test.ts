import { describe, expect, it } from 'vitest';
import type { CleanPlan, CleanStep } from '../../src/actions/clean/index.js';
import type { Item } from '../../src/core/types.js';
import {
  formatAge,
  formatBytes,
  renderItem,
  renderPlan,
  renderScan,
} from '../../src/output/text.js';
import type { ScanResult } from '../../src/scan/index.js';

const NOW = new Date('2030-01-10T00:00:00Z');

const item = (over: Partial<Item> = {}): Item => ({
  id: 'feat-3737-55dc50',
  kind: 'worktree',
  path: '/home/u/work/feat',
  sizeBytes: 646_000_000,
  partialSize: false,
  lastUsed: '2030-01-01T00:00:00Z',
  verdict: 'safe',
  evidence: [{ check: 'pushed', status: 'ok', detail: 'on origin' }],
  ...over,
});

const result = (over: Partial<ScanResult> = {}): ScanResult => ({
  schemaVersion: 1,
  generatedAt: NOW.toISOString(),
  items: [item()],
  skipped: 0,
  archives: { count: 2, bytes: 1_500_000 },
  lastFetch: {},
  ...over,
});

const step = (over: Partial<CleanStep> = {}): CleanStep => ({
  item: item(),
  action: 'remove-worktree',
  deleteBranch: false,
  rescueBranch: null,
  memory: null,
  needsItemConfirm: false,
  ignoreAge: false,
  keepFiles: false,
  keptBytes: 0,
  restorable: true,
  notRestored: null,
  ...over,
});

const plan = (steps: CleanStep[], refused: CleanPlan['refused'] = []): CleanPlan => ({
  steps,
  refused,
  totalBytes: steps.reduce((n, s) => n + s.item.sizeBytes, 0),
});

describe('formatBytes', () => {
  it('uses base 1000', () => {
    expect(formatBytes(2_700_000_000)).toBe('2.7 GB');
    expect(formatBytes(646_000_000)).toBe('646 MB');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999_999)).toBe('1.0 MB');
    expect(formatBytes(1000)).toBe('1.0 kB');
  });
});

describe('formatAge', () => {
  it('formats days, hours and unknown', () => {
    expect(formatAge(new Date('2030-01-09T21:00:00Z'), NOW)).toBe('3h ago');
    expect(formatAge(new Date('2029-12-31T00:00:00Z'), NOW)).toBe('10d ago');
    expect(formatAge(null, NOW)).toBe('unknown');
  });
});

describe('renderScan', () => {
  it('renders the spec example layout', () => {
    const text = renderScan(result());
    expect(text).toContain('feat-3737-55dc50');
    expect(text).toMatch(/646 MB\s+used 9d ago/);
    expect(text).toMatch(/-> safe/);
    expect(text).toContain('Archives: 2 (1.5 MB)');
  });

  it('shows the archives error instead of the count', () => {
    const text = renderScan(result({ archives: { count: 0, bytes: 0, error: 'corrupt index' } }));
    expect(text).toContain('Archives: unavailable (corrupt index)');
  });

  it('shows last fetch dates only offline', () => {
    const r = result({ lastFetch: { '/r/a': '2030-01-07T00:00:00Z', '/r/b': null } });
    expect(renderScan(r)).not.toContain('Last fetch');
    const text = renderScan(r, { offline: true });
    expect(text).toContain('Last fetch /r/a: 3d ago');
    expect(text).toContain('Last fetch /r/b: never');
  });
});

describe('renderItem', () => {
  it('lists the evidence', () => {
    const text = renderItem(
      item({ verdict: 'check', evidence: [{ check: 'dirty', status: 'fail', detail: '2 files' }] }),
      NOW,
    );
    expect(text).toContain('-> check');
    expect(text).toContain('[FAIL] dirty: 2 files');
  });
});

describe('renderPlan', () => {
  it('shows the warning, confirmation, memory, branches, evidence and total', () => {
    const text = renderPlan(
      plan(
        [
          step({
            restorable: false,
            notRestored: 'notes.txt',
            needsItemConfirm: true,
            deleteBranch: true,
            rescueBranch: 'cya/rescue/x',
            memory: { target: '/m', copies: [{ from: '/a.md', to: '/m/a.md' }], indexLines: [] },
            item: item({
              worktree: { repoPath: '/r', remoteUrl: null, branch: 'feat', head: 'abc' },
              evidence: [
                { check: 'handmade-ignored', status: 'fail', detail: 'notes.txt is ignored' },
              ],
            }),
          }),
        ],
        [{ id: 'zzz', reason: 'keep: in use' }],
      ),
      NOW,
      7,
    );
    expect(text).toContain('WARNING: restore will not bring back: notes.txt');
    expect(text).not.toContain('cannot be restored');
    expect(text).toContain('needs your confirmation');
    expect(text).toContain('/a.md -> /m/a.md');
    expect(text).toContain('branch feat will be deleted');
    expect(text).toContain('rescue branch cya/rescue/x');
    expect(text).toContain('handmade-ignored: notes.txt is ignored');
    expect(text).toContain('zzz: keep: in use');
    expect(text).toContain('Total: 646 MB');
  });

  it('says a branch is kept when its commits are on no remote', () => {
    const wt = (pushed: 'ok' | 'fail', deleteBranch = false) =>
      renderPlan(
        plan([
          step({
            deleteBranch,
            item: item({
              verdict: 'check',
              worktree: { repoPath: '/r', remoteUrl: null, branch: 'feat', head: 'abc' },
              evidence: [{ check: 'pushed', status: pushed, detail: 'x' }],
            }),
          }),
        ]),
        NOW,
        7,
      );
    expect(wt('fail')).toContain('branch feat kept: its commits exist only on this machine');
    expect(wt('ok', true)).not.toContain('kept: its commits');
    expect(wt('ok')).not.toContain('kept: its commits');
  });

  it('says "cannot be restored" only when nothing can come back', () => {
    expect(renderPlan(plan([step({ restorable: false })]), NOW, 7)).toContain('cannot be restored');
    expect(renderPlan(plan([step({ action: 'quarantine' })]), NOW, 7)).not.toMatch(/restore/);
  });

  it('shows an ignored age in days, or hours under a day', () => {
    const now = new Date('2030-01-06T00:00:00Z');
    const used = (lastUsed: string) =>
      renderPlan(plan([step({ ignoreAge: true, item: item({ lastUsed }) })]), now, 7);
    expect(used('2030-01-01T00:00:00Z')).toContain('age ignored (used 5 d ago)');
    expect(used('2030-01-05T21:00:00Z')).toContain('age ignored (used 3h ago)');
    expect(renderPlan(plan([step()]), now, 7)).not.toContain('age ignored');
  });

  it('shows the kept files with their size and how long they stay', () => {
    const kept = item({
      verdict: 'check',
      evidence: [
        {
          check: 'handmade-ignored',
          status: 'fail',
          detail: 'ignored files: .env, uploads/',
          entries: ['.env', 'uploads/'],
        },
      ],
    });
    const text = renderPlan(
      plan([step({ item: kept, keepFiles: true, keptBytes: 12_000 })]),
      NOW,
      7,
    );
    expect(text).toContain('  keeps .env, uploads/ (12 kB, 7 d)');
    expect(renderPlan(plan([step({ item: kept })]), NOW, 3)).not.toContain('keeps');
    expect(
      renderPlan(plan([step({ item: kept, keepFiles: true, keptBytes: 12_000 })]), NOW, 3),
    ).toContain('(12 kB, 3 d)');
  });

  it('says when a memory has nowhere to merge', () => {
    const text = renderPlan(
      plan([step({ memory: { target: null, copies: [], indexLines: [] } })]),
      NOW,
      7,
    );
    expect(text).toContain('nowhere to merge');
  });
});

describe('renderItem push command', () => {
  it('prints the push command for an unpushed worktree', () => {
    const out = renderItem(
      item({
        evidence: [{ check: 'pushed', status: 'fail', detail: 'not on any remote branch' }],
        worktree: { repoPath: '/r', remoteUrl: null, branch: 'b', head: 'abc' },
      }),
      NOW,
    );
    expect(out).toContain(
      "  push:      git -C '/home/u/work/feat' push -u origin 'HEAD:refs/heads/b'",
    );
  });

  it('prints nothing when the commit is pushed', () => {
    expect(renderItem(item(), NOW)).not.toContain('push:');
  });
});
