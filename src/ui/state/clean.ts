import type {
  CleanPlan,
  CleanProgress,
  CleanResult,
  CleanStep,
} from '../../actions/clean/index.js';
import type { Item } from '../../core/types.js';
import type { Choice, UiAction } from './reducer.js';
import { buildRows } from './rows.js';

// Selected ids in the order of the main list, every group open; unknown ids last
export function selectionOrder(items: Item[], selected: Record<string, Choice>): string[] {
  const open = { now: false, soon: false, decide: false, risk: false, keep: false };
  const all = { now: true, soon: true, decide: true, risk: true, keep: true };
  const listed = buildRows(items, { folded: open, smallOpen: all }, 0).flatMap((r) =>
    r.kind === 'item' && r.item.id in selected ? [r.item.id] : [],
  );
  return [...listed, ...Object.keys(selected).filter((id) => !listed.includes(id))];
}

export interface RunState {
  plan: CleanPlan;
  progress: CleanProgress;
  // what the interrupt said, shown until the run ends
  notice: string | null;
}

// Buttons always open on Cancel / No: deleting takes → then Enter
export type CleanView =
  | { name: 'planning' }
  | { name: 'failed'; error: string; ran: boolean }
  | { name: 'preview'; plan: CleanPlan; onDelete: boolean }
  | { name: 'running'; run: RunState }
  | { name: 'confirm'; run: RunState; step: CleanStep; onYes: boolean }
  | { name: 'summary'; plan: CleanPlan; result: CleanResult; interrupted: boolean };

export type CleanEvent =
  | { type: 'planned'; plan: CleanPlan }
  | { type: 'failed'; error: string }
  | { type: 'progress'; progress: CleanProgress }
  | { type: 'ask'; step: CleanStep }
  | { type: 'notice'; text: string }
  | { type: 'finished'; result: CleanResult; interrupted: boolean };

export type CleanEffect =
  | { type: 'close'; cleaned: boolean }
  | { type: 'run'; plan: CleanPlan }
  | { type: 'answer'; yes: boolean; interrupt: boolean }
  | { type: 'interrupt' };

const withRun = (view: CleanView, change: (run: RunState) => RunState): CleanView =>
  view.name === 'running' || view.name === 'confirm' ? { ...view, run: change(view.run) } : view;

export function cleanReducer(view: CleanView, event: CleanEvent): CleanView {
  switch (event.type) {
    case 'planned':
      return view.name === 'planning'
        ? { name: 'preview', plan: event.plan, onDelete: false }
        : view;
    case 'failed':
      return view.name === 'summary'
        ? view
        : { name: 'failed', error: event.error, ran: 'run' in view };
    case 'progress':
      return withRun(view, (run) => ({ ...run, progress: event.progress }));
    case 'notice':
      return withRun(view, (run) => ({ ...run, notice: event.text }));
    case 'ask':
      return view.name === 'running'
        ? { name: 'confirm', run: view.run, step: event.step, onYes: false }
        : view;
    case 'finished': {
      if (view.name !== 'running' && view.name !== 'confirm') return view;
      const { result, interrupted } = event;
      return { name: 'summary', plan: view.run.plan, result, interrupted };
    }
  }
}

const back = (action: UiAction): boolean => action.type === 'escape' || action.type === 'interrupt';

export function cleanKey(
  view: CleanView,
  action: UiAction,
): { view: CleanView; effect: CleanEffect | null } {
  const stay = { view, effect: null };
  switch (view.name) {
    case 'planning':
      return back(action) ? { view, effect: { type: 'close', cleaned: false } } : stay;
    case 'failed':
    case 'summary': {
      const cleaned = view.name === 'summary' || view.ran;
      return back(action) || action.type === 'enter'
        ? { view, effect: { type: 'close', cleaned } }
        : stay;
    }
    case 'preview': {
      const { plan } = view;
      if (action.type === 'left' || action.type === 'right') {
        const onDelete = action.type === 'right' && plan.steps.length > 0;
        return onDelete === view.onDelete ? stay : { view: { ...view, onDelete }, effect: null };
      }
      if (action.type === 'enter' && view.onDelete) {
        const run = { plan, progress: { index: 0, done: [], aborted: [] }, notice: null };
        return { view: { name: 'running', run }, effect: { type: 'run', plan } };
      }
      return back(action) || action.type === 'enter'
        ? { view, effect: { type: 'close', cleaned: false } }
        : stay;
    }
    case 'confirm': {
      if (action.type === 'left' || action.type === 'right') {
        return { view: { ...view, onYes: action.type === 'right' }, effect: null };
      }
      if (action.type !== 'enter' && !back(action)) return stay;
      const yes = action.type === 'enter' && view.onYes;
      return {
        view: { name: 'running', run: view.run },
        effect: { type: 'answer', yes, interrupt: action.type === 'interrupt' },
      };
    }
    case 'running':
      return back(action) ? { view, effect: { type: 'interrupt' } } : stay;
  }
}
