import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMascotPose } from '../../src/ui/hooks/useMascotPose.js';
import type { Mood } from '../../src/ui/mascot.js';

type Input = { active: boolean; mood: Mood; checking: boolean; selected: number; cleans: number };

function Probe(input: Input) {
  return <Text>{JSON.stringify(useMascotPose(input))}</Text>;
}

const base: Input = { active: true, mood: 'worried', checking: false, selected: 0, cleans: 0 };
const pose = (frame: string | undefined) => JSON.parse(frame ?? '{}');
// small steps: Ink and React flush their updates on timers too
async function wait(ms: number) {
  for (let t = 0; t <= ms; t += 10) await vi.advanceTimersByTimeAsync(10);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useMascotPose', () => {
  it('jumps when the selection grows, and not when it shrinks', async () => {
    const view = render(<Probe {...base} />);
    view.rerender(<Probe {...base} selected={1} />);
    await wait(0);
    expect(pose(view.lastFrame())).toMatchObject({ jump: true, mood: 'happy' });
    await wait(200);
    expect(pose(view.lastFrame())).toMatchObject({ jump: false, mood: 'happy' });
    await wait(700);
    expect(pose(view.lastFrame())).toMatchObject({ mood: 'worried' });
    view.rerender(<Probe {...base} selected={0} />);
    await wait(0);
    expect(pose(view.lastFrame())).toMatchObject({ jump: false, mood: 'worried' });
    view.unmount();
  });

  it('is happy after a clean, even when it comes back active at the same time', async () => {
    const view = render(<Probe {...base} active={false} />);
    view.rerender(<Probe {...base} cleans={1} />);
    await wait(0);
    expect(pose(view.lastFrame())).toMatchObject({ mood: 'happy' });
    await wait(2100);
    expect(pose(view.lastFrame())).toMatchObject({ mood: 'worried' });
    view.unmount();
  });

  it('moves the antenna over time only while active', async () => {
    const view = render(<Probe {...base} />);
    const first = pose(view.lastFrame()).antenna;
    await wait(1300);
    expect(pose(view.lastFrame()).antenna).not.toBe(first);
    view.rerender(<Probe {...base} active={false} />);
    await wait(0);
    const paused = view.lastFrame();
    await wait(2000);
    expect(view.lastFrame()).toBe(paused);
    view.unmount();
  });

  it('keeps moving when a timer fires a millisecond early', async () => {
    const real = Date.now.bind(Date);
    let lag = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() - lag);
    const view = render(<Probe {...base} />);
    lag = 1;
    await wait(1300);
    lag = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      await wait(100);
      seen.add(pose(view.lastFrame()).antenna);
    }
    expect(seen.size).toBeGreaterThan(1);
    view.unmount();
  });
});
