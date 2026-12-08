import { describe, expect, it } from 'vitest';
import type { CleanPlan, CleanStep } from '../../src/actions/clean/index.js';
import type { Item } from '../../src/core/types.js';
import {
  cleanKey,
  cleanReducer,
  selectionOrder,
  type CleanView,
} from '../../src/ui/state/clean.js';

const item: Item = {
  id: 'w1',
  kind: 'worktree',
  path: '/w/w1',
  sizeBytes: 10,
  partialSize: false,
  lastUsed: null,
  verdict: 'check',
  evidence: [],
};
const step: CleanStep = {
  item,
  action: 'remove-worktree',
  deleteBranch: false,
  rescueBranch: null,
  memory: null,
  needsItemConfirm: true,
  ignoreAge: false,
  keepFiles: false,
  keptBytes: 0,
  restorable: true,
  notRestored: null,
};
const plan: CleanPlan = { steps: [step], refused: [], totalBytes: 10 };
const empty: CleanPlan = { steps: [], refused: [{ id: 'x', reason: 'not found' }], totalBytes: 0 };
const preview = cleanReducer({ name: 'planning' }, { type: 'planned', plan });
const progress = { index: 0, done: [], aborted: [] };
const running: CleanView = { name: 'running', run: { plan, progress, notice: null } };

describe('clean flow state', () => {
  it('opens the preview on Cancel and needs → then Enter to run', () => {
    expect(preview).toEqual({ name: 'preview', plan, onDelete: false });
    expect(cleanKey(preview, { type: 'enter' }).effect).toEqual({ type: 'close', cleaned: false });
    const right = cleanKey(preview, { type: 'right' }).view;
    expect(right).toEqual({ name: 'preview', plan, onDelete: true });
    expect(cleanKey(right, { type: 'left' }).view).toEqual(preview);
    expect(cleanKey(right, { type: 'enter' })).toEqual({
      view: running,
      effect: { type: 'run', plan },
    });
    expect(cleanKey(right, { type: 'escape' }).effect).toEqual({ type: 'close', cleaned: false });
  });

  it('a plan without steps never runs', () => {
    const none = cleanReducer({ name: 'planning' }, { type: 'planned', plan: empty });
    const right = cleanKey(none, { type: 'right' }).view;
    expect(right).toEqual(none);
    expect(cleanKey(right, { type: 'enter' }).effect).toEqual({ type: 'close', cleaned: false });
  });

  it('asks on No; Escape is No; Ctrl-C is No and an interrupt', () => {
    const ask = cleanReducer(running, { type: 'ask', step });
    expect(ask).toMatchObject({ name: 'confirm', onYes: false });
    expect(cleanKey(ask, { type: 'enter' })).toEqual({
      view: running,
      effect: { type: 'answer', yes: false, interrupt: false },
    });
    expect(cleanKey(ask, { type: 'escape' }).effect).toEqual({
      type: 'answer',
      yes: false,
      interrupt: false,
    });
    expect(cleanKey(ask, { type: 'interrupt' }).effect).toEqual({
      type: 'answer',
      yes: false,
      interrupt: true,
    });
    const yes = cleanKey(ask, { type: 'right' }).view;
    expect(cleanKey(yes, { type: 'enter' }).effect).toEqual({
      type: 'answer',
      yes: true,
      interrupt: false,
    });
  });

  it('Escape or Ctrl-C while running interrupts; the summary closes as cleaned', () => {
    expect(cleanKey(running, { type: 'escape' })).toEqual({
      view: running,
      effect: { type: 'interrupt' },
    });
    expect(cleanKey(running, { type: 'interrupt' }).effect).toEqual({ type: 'interrupt' });
    const result = { done: [], aborted: [], warnings: [], freedBytes: 0, quarantinedBytes: 0 };
    const summary = cleanReducer(running, { type: 'finished', result, interrupted: false });
    expect(summary).toMatchObject({ name: 'summary', result });
    expect(cleanKey(summary, { type: 'escape' }).effect).toEqual({ type: 'close', cleaned: true });
    expect(cleanKey(summary, { type: 'enter' }).effect).toEqual({ type: 'close', cleaned: true });
  });

  it('a failed plan goes back untouched; a failed run comes back as cleaned', () => {
    const failed = cleanReducer({ name: 'planning' }, { type: 'failed', error: 'boom' });
    expect(failed).toEqual({ name: 'failed', error: 'boom', ran: false });
    expect(cleanKey(failed, { type: 'escape' }).effect).toEqual({ type: 'close', cleaned: false });
    const broken = cleanReducer(running, { type: 'failed', error: 'boom' });
    expect(cleanKey(broken, { type: 'enter' }).effect).toEqual({ type: 'close', cleaned: true });
  });

  it('keeps the notice and progress across a confirmation', () => {
    const noticed = cleanReducer(running, { type: 'notice', text: 'stopping' });
    const ask = cleanReducer(noticed, { type: 'ask', step });
    const moved = cleanReducer(ask, { type: 'progress', progress: { ...progress, index: 1 } });
    expect(moved).toMatchObject({
      name: 'confirm',
      run: { notice: 'stopping', progress: { index: 1 } },
    });
    expect(cleanReducer(preview, { type: 'notice', text: 'x' })).toBe(preview);
  });

  it('orders the selection like the main list, unknown ids last', () => {
    const at = (id: string, group: Item['group'], sizeBytes: number): Item => ({
      ...item,
      id,
      group,
      sizeBytes,
    });
    const items = [
      at('s', 'soon', 5e6),
      at('n1', 'now', 2e6),
      at('n2', 'now', 9e6),
      at('t', 'now', 10),
    ];
    const selected = { gone: {}, t: {}, s: {}, n1: {}, n2: {} };
    expect(selectionOrder(items, selected)).toEqual(['n2', 'n1', 't', 's', 'gone']);
  });
});
