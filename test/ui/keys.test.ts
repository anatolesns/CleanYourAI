import type { Key } from 'ink';
import { describe, expect, it } from 'vitest';
import { keyAction } from '../../src/ui/state/keys.js';

const none: Key = {
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  home: false,
  end: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  super: false,
  hyper: false,
  capsLock: false,
  numLock: false,
};

describe('keyAction', () => {
  it('maps the four keys and Ctrl-C, nothing else', () => {
    expect(keyAction('', { ...none, upArrow: true })).toEqual({ type: 'up' });
    expect(keyAction(' ', none)).toEqual({ type: 'space' });
    expect(keyAction('', { ...none, escape: true })).toEqual({ type: 'escape' });
    expect(keyAction('c', { ...none, ctrl: true })).toEqual({ type: 'interrupt' });
    expect(keyAction('c', none)).toBeNull();
    expect(keyAction('q', none)).toBeNull();
  });
});
