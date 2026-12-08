import { useEffect, useState } from 'react';
import type { Ctx, Item } from '../../core/types.js';
import { replaceItem } from '../state/merge.js';
import { useOnlineCheck, type Progress } from './useOnlineCheck.js';

export interface Scan {
  status: 'loading' | 'ready' | 'failed';
  items: Item[];
  skipped: number;
  progress: Progress | null;
  error: string | null;
  refresh(id?: string): Promise<void>;
  // offline then online again, as at start
  rescan(): void;
  setIncludeSkipped(show: boolean): void;
}

type Data = Pick<Scan, 'status' | 'items' | 'skipped' | 'error'>;

// Offline scan first for an immediate list, then an online scan with progress.
export function useScan(ctx: Ctx): Scan {
  const [data, setData] = useState<Data>({ status: 'loading', items: [], skipped: 0, error: null });
  const [includeSkipped, setIncludeSkipped] = useState(false);
  const [round, setRound] = useState(0);
  const { progress, scanAll, checkOne } = useOnlineCheck(ctx, {
    all: (result) =>
      setData({ status: 'ready', items: result.items, skipped: result.skipped, error: null }),
    one: (id, item) => setData((d) => ({ ...d, items: replaceItem(d.items, id, item) })),
    failed: (error) =>
      setData((d) => ({ ...d, error, status: d.status === 'loading' ? 'failed' : d.status })),
  });

  useEffect(() => {
    void scanAll(true, includeSkipped).then((current) => {
      if (current) void scanAll(false, includeSkipped);
    });
  }, [scanAll, includeSkipped, round]);

  return {
    ...data,
    progress,
    setIncludeSkipped,
    rescan: () => setRound((r) => r + 1),
    refresh: async (id) => {
      if (id === undefined) await scanAll(false, includeSkipped);
      else await checkOne(id);
    },
  };
}
