import { afterEach, describe, expect, it } from 'vitest';
import type { CleanStep } from '../../src/actions/clean/index.js';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { resolvePaths } from '../../src/core/paths.js';
import type { Ctx, Evidence } from '../../src/core/types.js';
import { ConfirmDialog } from '../../src/ui/components/ConfirmDialog.js';
import { mountInTerminal } from './terminal.js';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
});

const ctx: Ctx = {
  paths: resolvePaths({ HOME: '/nonexistent' }, 1000),
  settings: { ...DEFAULT_SETTINGS },
  now: () => new Date('2030-01-01T00:00:00Z'),
  run: () => Promise.reject(new Error('no process expected')),
};

const step: CleanStep = {
  item: {
    id: 'w1',
    kind: 'worktree',
    path: '/w/w1',
    sizeBytes: 10,
    partialSize: false,
    lastUsed: null,
    verdict: 'check',
    evidence: Array.from({ length: 30 }, (_, i): Evidence => ({
      check: 'pushed',
      status: 'fail',
      detail: `problem ${i}`,
    })),
  },
  action: 'remove-worktree',
  deleteBranch: false,
  rescueBranch: null,
  memory: null,
  needsItemConfirm: true,
  ignoreAge: false,
  keepFiles: false,
  keptBytes: 0,
  restorable: false,
  notRestored: null,
};

describe('ConfirmDialog', () => {
  it('keeps the question and the buttons on a short screen', () => {
    const term = mountInTerminal(<ConfirmDialog ctx={ctx} step={step} onYes={false} />, {
      columns: 80,
      rows: 16,
    });
    mounted.push(term.unmount);
    const lines = term.frame().split('\n');
    expect(lines.length).toBeLessThan(16);
    expect(lines[0]).toContain('Delete worktree w1 anyway?');
    expect(term.frame()).toContain('> [ No ]');
    expect(term.frame()).toMatch(/\+\d+ more/);
  });
});
