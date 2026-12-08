import { useInput } from 'ink';
import { useState } from 'react';

// First visible line of a list scrolled with up and down
export function useScroll(total: number, height: number): number {
  const [start, setStart] = useState(0);
  const last = Math.max(0, total - height);
  useInput((_input, key) => {
    if (key.upArrow) setStart((s) => Math.max(0, Math.min(s, last) - 1));
    else if (key.downArrow) setStart((s) => Math.min(last, s + 1));
  });
  return Math.min(start, last);
}
