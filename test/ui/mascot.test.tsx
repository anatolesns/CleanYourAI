import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { describe, expect, it } from 'vitest';
import { MascotLine } from '../../src/ui/components/MascotLine.js';
import { BIG, BIG_WIDTH } from '../../src/ui/mascot.js';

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

describe('MascotLine', () => {
  it("keeps the line's text", () => {
    for (const line of [...BIG, '──▀──']) {
      const view = render(<MascotLine line={line} />);
      expect(view.lastFrame()).toBe(line.trimEnd());
      view.unmount();
    }
  });
});
