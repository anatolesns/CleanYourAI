import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { describe, expect, it } from 'vitest';
import { MascotLine } from '../../src/ui/components/MascotLine.js';
import { BIG, BIG_WIDTH, drawMascot, type Pose } from '../../src/ui/mascot.js';

describe('mascot drawings', () => {
  it('every BIG line has the same width', () => {
    const widths = new Set(BIG.map((l) => stringWidth(l)));
    expect(widths.size).toBe(1);
    expect(BIG.length).toBeGreaterThanOrEqual(5);
  });

  it('BIG_WIDTH is the width of every line', () => {
    expect(BIG.every((l) => stringWidth(l) === BIG_WIDTH)).toBe(true);
  });

  it('the last line holds only the feet, so it can be drawn into a rule', () => {
    expect(BIG.at(-1)).toMatch(/^[ ▀]+$/);
    expect(BIG.at(-1)).toMatch(/▀/);
  });
});

describe('drawMascot', () => {
  const moods = ['neutral', 'sleepy', 'curious', 'worried', 'happy'] as const;
  const poses: Pose[] = moods.flatMap((mood) =>
    (['left', 'up', 'right'] as const).flatMap((antenna) =>
      [false, true].flatMap((blink) =>
        [false, true].map((jump) => ({ mood, antenna, blink, jump })),
      ),
    ),
  );

  it('keeps every frame at 7 lines of BIG_WIDTH, feet only on the last line', () => {
    for (const pose of poses) {
      const lines = drawMascot(pose);
      expect(lines).toHaveLength(7);
      expect(lines.every((l) => stringWidth(l) === BIG_WIDTH)).toBe(true);
      expect(lines.at(-1)).toMatch(/^[ ▀]*$/);
    }
  });

  it('draws the neutral pose as BIG', () => {
    expect(drawMascot({ mood: 'neutral', antenna: 'right', blink: false, jump: false })).toEqual(
      BIG,
    );
  });

  it('lifts the whole mascot one line for a jump', () => {
    const still = drawMascot({ mood: 'happy', antenna: 'up', blink: false, jump: false });
    const jump = drawMascot({ mood: 'happy', antenna: 'up', blink: false, jump: true });
    expect(jump.slice(0, 6)).toEqual(still.slice(1));
    expect(jump[6]?.trim()).toBe('');
  });

  it('shows the mood in the face', () => {
    const face = (mood: Pose['mood'], blink = false) =>
      drawMascot({ mood, antenna: 'right', blink, jump: false }).join('\n');
    expect(face('worried')).toContain('▐ ▄▀   ▀▄ ▌');
    expect(face('sleepy')).toContain('▐ ▄     ▄ ▌');
    expect(face('neutral')).toContain('▐ ▀ ▀ ▀ ▀ ▌');
    expect(face('neutral', true)).toContain('▐ ▀▀▀ ▀▀▀ ▌');
    expect(face('worried', true)).toContain('▐ ▄     ▄ ▌');
  });
});

describe('MascotLine', () => {
  it("keeps the line's text", () => {
    for (const line of [...BIG, '──▀──']) {
      const view = render(<MascotLine line={line} />);
      expect(view.lastFrame()).toBe(line.trimEnd());
      view.unmount();
    }
  });
});
