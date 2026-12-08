import { useRef } from 'react';

// First visible row of a window that scrolls only when the cursor leaves it
export function useViewport(cursor: number, total: number, height: number): number {
  const start = useRef(0);
  let next = start.current;
  if (cursor < next) next = cursor;
  if (cursor >= next + height) next = cursor - height + 1;
  next = Math.max(0, Math.min(next, total - height));
  start.current = next;
  return next;
}
