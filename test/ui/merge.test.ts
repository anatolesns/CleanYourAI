import { describe, expect, it } from 'vitest';
import { replaceItem, withChecks } from '../../src/ui/state/merge.js';
import { item } from './items.js';

describe('replaceItem', () => {
  it('replaces in place, appends a new item and removes a gone one', () => {
    const list = [item('a', 'now'), item('b', 'risk')];
    expect(replaceItem(list, 'b', item('b', 'keep')).map((i) => i.group)).toEqual(['now', 'keep']);
    expect(replaceItem(list, 'c', item('c', 'now')).map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(replaceItem(list, 'a', null).map((i) => i.id)).toEqual(['b']);
  });
});

describe('withChecks', () => {
  it('lays newer single checks over a whole scan result', () => {
    const scanned = [item('a', 'risk'), item('b', 'now')];
    const checks = new Map([
      ['a', item('a', 'now')],
      ['b', null],
    ]);
    expect(withChecks(scanned, checks)).toEqual([item('a', 'now')]);
    expect(withChecks(scanned, new Map())).toBe(scanned);
  });
});
