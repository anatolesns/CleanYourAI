import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { describe, expect, it, vi } from 'vitest';
import type { Item } from '../../src/core/types.js';
import { useUi } from '../../src/ui/hooks/useUi.js';
import { rowKey } from '../../src/ui/state/rows.js';
import { item } from './items.js';

function Probe({ items, onCheckAll }: { items: Item[]; onCheckAll: () => void }) {
  const { state, rows } = useUi(items, 0, onCheckAll);
  const row = rows[state.cursor];
  return (
    <Text>
      {JSON.stringify({
        at: row === undefined ? null : rowKey(row),
        screen: state.screen.name,
        selected: Object.keys(state.selected),
      })}
    </Text>
  );
}

const tick = () => new Promise((r) => setTimeout(r, 20));

async function press(stdin: { write(data: string): void }, ...keys: string[]) {
  for (const key of keys) {
    stdin.write(key);
    await tick();
  }
}

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const RIGHT = '\u001B[C';
const LEFT = '\u001B[D';
const items = [item('n1', 'now'), item('s1', 'soon'), item('s2', 'soon', 2_000_000)];

describe('useUi', () => {
  it('drives the list with the arrows, space and enter', async () => {
    const view = render(<Probe items={items} onCheckAll={() => undefined} />);
    await tick();
    expect(view.lastFrame()).toContain('"at":"group:now"');
    await press(view.stdin, RIGHT, DOWN, ' ');
    expect(view.lastFrame()).toContain('"at":"item:n1"');
    expect(view.lastFrame()).toContain('"selected":["n1"]');
    await press(view.stdin, LEFT, UP);
    expect(view.lastFrame()).toContain('"at":"group:now"');
    await press(view.stdin, RIGHT, DOWN, '\r');
    expect(view.lastFrame()).toContain('"screen":"menu"');
    view.unmount();
  });

  it('runs check-all on enter and quits on escape', async () => {
    const onCheckAll = vi.fn();
    const view = render(<Probe items={items} onCheckAll={onCheckAll} />);
    await tick();
    // group:now, group:soon, item:s1, item:s2, command:clean, command:check-all
    await press(view.stdin, DOWN, DOWN, DOWN, DOWN, DOWN, '\r');
    expect(view.lastFrame()).toContain('"at":"command:check-all"');
    expect(onCheckAll).toHaveBeenCalledTimes(1);
    await press(view.stdin, '\u001B');
    expect(view.lastFrame()).toContain('"screen":"exit"');
    view.unmount();
  });

  it('keeps the cursor on the same item when the items change', async () => {
    const view = render(<Probe items={items} onCheckAll={() => undefined} />);
    await tick();
    await press(view.stdin, DOWN, DOWN, DOWN, ' ');
    expect(view.lastFrame()).toContain('"at":"item:s2"');
    view.rerender(
      <Probe items={[item('s2', 'risk', 2_000_000), ...items.slice(1, 2)]} onCheckAll={() => {}} />,
    );
    await tick();
    // s2 is now hidden in the folded risk group: the previous row takes the cursor
    expect(view.lastFrame()).toContain('"at":"item:s1"');
    expect(view.lastFrame()).toContain('"selected":["s2"]');
    view.unmount();
  });
});
