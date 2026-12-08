import { useCallback, useEffect, useRef, useState } from 'react';
import { checkOnline } from '../../actions/online.js';
import type { Ctx, Item } from '../../core/types.js';
import { scan, type ScanResult } from '../../scan/index.js';
import { withChecks } from '../state/merge.js';

export interface ScanHandlers {
  all(result: ScanResult): void;
  one(id: string, item: Item | null): void;
  failed(message: string): void;
}

export interface Progress {
  done: number;
  total: number;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// Runs whole scans and single-item checks; a whole scan makes every older request stale.
export function useOnlineCheck(ctx: Ctx, handlers: ScanHandlers) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const generation = useRef(0);
  // single checks applied since the current whole scan started
  const checked = useRef(new Map<string, Item | null>());
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const scanAll = useCallback(
    async (offline: boolean, includeSkipped = false): Promise<boolean> => {
      const mine = ++generation.current;
      const current = () => mine === generation.current;
      checked.current = new Map();
      if (!offline) setProgress({ done: 0, total: 0 });
      try {
        const result = await scan(ctx, {
          offline,
          includeSkipped,
          onProgress: (done, total) => {
            if (current()) setProgress({ done, total });
          },
        });
        if (current()) {
          latest.current.all({ ...result, items: withChecks(result.items, checked.current) });
        }
      } catch (e) {
        if (current()) latest.current.failed(message(e));
      } finally {
        if (current() && !offline) setProgress(null);
      }
      return current();
    },
    [ctx],
  );

  const checkOne = useCallback(
    async (id: string): Promise<void> => {
      const mine = generation.current;
      try {
        const item = await checkOnline(ctx, id);
        if (mine === generation.current) {
          checked.current.set(id, item);
          latest.current.one(id, item);
        }
      } catch (e) {
        if (mine === generation.current) latest.current.failed(message(e));
      }
    },
    [ctx],
  );

  return { progress, scanAll, checkOne };
}
