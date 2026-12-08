import { useEffect, useState } from 'react';
import type { Ctx, Item } from '../../core/types.js';
import { useOnlineCheck, type Progress } from './useOnlineCheck.js';

export interface Scan {
  status: 'loading' | 'ready' | 'failed';
  items: Item[];
  skipped: number;
  progress: Progress | null;
  error: string | null;
  refresh(id?: string): void;
}

type Data = Pick<Scan, 'status' | 'items' | 'skipped' | 'error'>;

function replaceItem(items: Item[], id: string, item: Item | null): Item[] {
  if (item === null) return items.filter((i) => i.id !== id);
  return items.some((i) => i.id === id)
    ? items.map((i) => (i.id === id ? item : i))
    : [...items, item];
}

// Offline scan first for an immediate list, then an online scan with progress.
export function useScan(ctx: Ctx): Scan {
  const [data, setData] = useState<Data>({ status: 'loading', items: [], skipped: 0, error: null });
  const { progress, scanAll, checkOne } = useOnlineCheck(ctx, {
    all: (result) =>
      setData({ status: 'ready', items: result.items, skipped: result.skipped, error: null }),
    one: (id, item) => setData((d) => ({ ...d, items: replaceItem(d.items, id, item) })),
    failed: (error) =>
      setData((d) => ({ ...d, error, status: d.status === 'loading' ? 'failed' : d.status })),
  });

  useEffect(() => {
    void scanAll(true).then((current) => {
      if (current) void scanAll(false);
    });
  }, [scanAll]);

  return {
    ...data,
    progress,
    refresh: (id) => void (id === undefined ? scanAll(false) : checkOne(id)),
  };
}
