import { useInput } from 'ink';
import { useEffect, useRef, useState } from 'react';
import {
  executeClean,
  planClean,
  type CleanPlan,
  type CleanResult,
  type CleanStep,
} from '../../actions/clean/index.js';
import {
  createInterrupt,
  processInterrupt,
  signalExitCode,
  type Interrupt,
} from '../../core/interrupt.js';
import type { Ctx, Item } from '../../core/types.js';
import {
  cleanKey,
  cleanReducer,
  selectionOrder,
  type CleanEffect,
  type CleanEvent,
  type CleanView,
} from '../state/clean.js';
import { keyAction } from '../state/keys.js';
import type { Choice } from '../state/reducer.js';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const outcome = (signal: NodeJS.Signals, r: CleanResult): string =>
  [
    `cya: stopped by ${signal}; done: ${r.done.join(', ') || 'none'}`,
    ...r.aborted.map((a) => `  ${a.id}: ${a.reason}`),
    'the journal lists what was done',
  ].join('\n');

export interface CleanInput {
  items: Item[];
  selected: Record<string, Choice>;
  // the background online check: planning waits for it to end
  scanning: boolean;
  // the terminal is too small: only Escape and Ctrl-C act
  limited: boolean;
  onClose: (cleaned: boolean) => void;
  // leaves the program with the exit code and the last words
  forceExit: (code: number, text: string) => void;
}

// Plans the selection online, then runs it with per-item answers and its own interrupt.
export function useClean(ctx: Ctx, input: CleanInput): CleanView {
  const { scanning, limited, onClose, forceExit } = input;
  const [view, setView] = useState<CleanView>({ name: 'planning' });
  // keys and async events both move from the latest view, not the last rendered one
  const latest = useRef(view);
  const answer = useRef<(yes: boolean) => void>(() => undefined);
  const interrupt = useRef<Interrupt | null>(null);
  // the selection at opening; later scans do not change this clean
  const chosen = useRef(input);
  const planned = useRef(false);

  const show = (next: CleanView) => {
    latest.current = next;
    setView(next);
  };
  const on = (event: CleanEvent) => show(cleanReducer(latest.current, event));

  useEffect(() => {
    if (scanning || planned.current) return;
    planned.current = true;
    let stale = false;
    const { items, selected } = chosen.current;
    planClean(ctx, selectionOrder(items, selected), { offline: false, options: selected }).then(
      (plan) => !stale && on({ type: 'planned', plan }),
      (err: unknown) => !stale && on({ type: 'failed', error: message(err) }),
    );
    return () => {
      stale = true;
    };
  }, [scanning]);

  const run = async (plan: CleanPlan) => {
    let said = '';
    const stop = createInterrupt({
      warn: (text) => {
        said = text;
        on({ type: 'notice', text });
      },
      exit: (code) => forceExit(code, said),
      waitFirst: true,
    });
    interrupt.current = stop;
    // a process signal (SIGTERM...) also lets the current step finish
    const both: Interrupt = {
      ...stop,
      requested: () => stop.requested() || processInterrupt.requested(),
      critical: (fn, label) => processInterrupt.critical(() => stop.critical(fn, label), label),
    };
    const confirm = (step: CleanStep) =>
      new Promise<boolean>((resolve) => {
        answer.current = resolve;
        on({ type: 'ask', step });
      });
    try {
      const result = await executeClean(ctx, plan, confirm, both, (progress) =>
        on({ type: 'progress', progress }),
      );
      const signal = processInterrupt.stoppedBy();
      if (signal !== null) forceExit(signalExitCode(signal), outcome(signal, result));
      else on({ type: 'finished', result, interrupted: stop.requested() });
    } catch (err) {
      on({ type: 'failed', error: message(err) });
    }
  };

  const perform = (effect: CleanEffect) => {
    switch (effect.type) {
      case 'close':
        return onClose(effect.cleaned);
      case 'run':
        return void run(effect.plan);
      case 'answer':
        if (effect.interrupt) interrupt.current?.onSignal('SIGINT');
        return answer.current(effect.yes);
      case 'interrupt':
        return interrupt.current?.onSignal('SIGINT');
    }
  };

  useInput((text, key) => {
    const action = keyAction(text, key);
    if (action === null) return;
    if (limited && action.type !== 'escape' && action.type !== 'interrupt') return;
    const next = cleanKey(latest.current, action);
    if (next.view !== latest.current) show(next.view);
    if (next.effect !== null) perform(next.effect);
  });

  return view;
}
