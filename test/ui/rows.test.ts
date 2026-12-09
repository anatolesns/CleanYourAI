import { describe, expect, it } from 'vitest';
import { initialUiState, type UiState } from '../../src/ui/state/reducer.js';
import { buildRows, rowKey } from '../../src/ui/state/rows.js';
import { item } from './items.js';

const open: UiState = {
  ...initialUiState(),
  folded: { now: false, soon: false, decide: false, risk: false, keep: false },
};

describe('buildRows', () => {
  it('orders groups now, soon, decide, risk, keep and omits empty groups', () => {
    const rows = buildRows(
      [item('k', 'keep'), item('r', 'risk'), item('n', 'now'), item('d', 'decide')],
      open,
      0,
    );
    expect(rows.filter((r) => r.kind === 'group').map((r) => r.group)).toEqual([
      'now',
      'decide',
      'risk',
      'keep',
    ]);
  });

  it('sorts items by size, largest first, with group totals', () => {
    const rows = buildRows(
      [item('a', 'now', 2_000_000), item('b', 'now', 9_000_000), item('c', 'now', 4_000_000)],
      open,
      0,
    );
    expect(rows.slice(0, 4).map(rowKey)).toEqual(['group:now', 'item:b', 'item:c', 'item:a']);
    expect(rows[0]).toMatchObject({ bytes: 15_000_000, count: 3, folded: false });
  });

  it('gathers 157 small items into one folded small row', () => {
    const small = Array.from({ length: 157 }, (_, i) => item(`s${i}`, 'now', 1000));
    const rows = buildRows([item('big', 'now'), ...small], open, 0);
    expect(rows.map(rowKey)).toEqual([
      'group:now',
      'item:big',
      'small:now',
      'command:clean',
      'command:check-all',
    ]);
    expect(rows[2]).toEqual({
      kind: 'small',
      group: 'now',
      count: 157,
      bytes: 157_000,
      folded: true,
      items: small,
    });
    const header = rows[0];
    expect(header?.kind === 'group' && header.items.map((i) => i.id)).toEqual([
      'big',
      ...small.map((s) => s.id),
    ]);
  });

  it('lists small items under their row when it is open', () => {
    const rows = buildRows(
      [item('x', 'soon', 10), item('y', 'soon', 999_999)],
      { ...open, smallOpen: { ...open.smallOpen, soon: true } },
      0,
    );
    expect(rows.map(rowKey).slice(0, 4)).toEqual(['group:soon', 'small:soon', 'item:y', 'item:x']);
    expect(rows[1]).toMatchObject({ folded: false });
  });

  it('hides the items of a folded group', () => {
    const rows = buildRows([item('a', 'now'), item('b', 'risk')], initialUiState(), 0);
    expect(rows.map(rowKey)).toEqual([
      'group:now',
      'item:a',
      'group:risk',
      'command:clean',
      'command:check-all',
    ]);
  });

  it('adds the show-skipped row only when some items are skipped', () => {
    expect(buildRows([], open, 3).map(rowKey)).toEqual([
      'command:clean',
      'command:show-skipped',
      'command:check-all',
    ]);
  });
});
