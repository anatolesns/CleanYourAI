import type { Key } from 'ink';
import type { UiAction } from './reducer.js';

export function keyAction(input: string, key: Key): UiAction | null {
  if (key.upArrow) return { type: 'up' };
  if (key.downArrow) return { type: 'down' };
  if (key.leftArrow) return { type: 'left' };
  if (key.rightArrow) return { type: 'right' };
  if (key.return) return { type: 'enter' };
  if (key.escape) return { type: 'escape' };
  if (input === ' ') return { type: 'space' };
  if (key.ctrl && input === 'c') return { type: 'interrupt' };
  return null;
}
