import { useInput } from 'ink';
import { useEffect, useRef, useState } from 'react';
import {
  executeClean,
  planClean,
  type CleanPlan,
  type CleanStep,
} from '../../actions/clean/index.js';
import { createInterrupt, type Interrupt } from '../../core/interrupt.js';
import type { Ctx } from '../../core/types.js';
import {
  cleanKey,
  cleanReducer,
  type CleanEffect,
  type CleanEvent,
  type CleanView,
} from '../state/clean.js';
import { keyAction } from '../state/keys.js';
import type { Choice } from '../state/reducer.js';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// Plans the selection online, then runs it with per-item answers and its own interrupt.
// `forceExit` gets the exit code and the interrupt's last words.
export function useClean(
  ctx: Ctx,
  selected: Record<string, Choice>,
  onClose: (cleaned: boolean) => void,
  forceExit: (code: number, text: string) => void,
): CleanView {
  const [view, setView] = useState<CleanView>({ name: 'planning' });
  // keys and async events both move from the latest view, not the last rendered one
  const latest = useRef(view);
  const answer = useRef<(yes: boolean) => void>(() => undefined);
  const interrupt = useRef<Interrupt | null>(null);

  const show = (next: CleanView) => {
    latest.current = next;
    setView(next);
  };
  const on = (event: CleanEvent) => show(cleanReducer(latest.current, event));

  // the plan is built once, for the selection at opening
  useEffect(() => {
    let stale = false;
    planClean(ctx, Object.keys(selected), { offline: false, options: selected }).then(
      (plan) => !stale && on({ type: 'planned', plan }),
      (err: unknown) => !stale && on({ type: 'failed', error: message(err) }),
    );
    return () => {
      stale = true;
    };
  }, []);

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
    const confirm = (step: CleanStep) =>
      new Promise<boolean>((resolve) => {
        answer.current = resolve;
        on({ type: 'ask', step });
      });
    try {
      const result = await executeClean(ctx, plan, confirm, stop, (progress) =>
        on({ type: 'progress', progress }),
      );
      on({ type: 'finished', result, interrupted: stop.requested() });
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

  useInput((input, key) => {
    const action = keyAction(input, key);
    if (action === null) return;
    const next = cleanKey(latest.current, action);
    if (next.view !== latest.current) show(next.view);
    if (next.effect !== null) perform(next.effect);
  });

  return view;
}
