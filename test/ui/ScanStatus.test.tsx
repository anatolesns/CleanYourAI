import { afterEach, describe, expect, it } from 'vitest';
import { ScanStatus } from '../../src/ui/components/ScanStatus.js';
import { mountInTerminal } from './terminal.js';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
});

const show = (props: Parameters<typeof ScanStatus>[0]) => {
  const term = mountInTerminal(<ScanStatus {...props} />, { columns: 80, rows: 5 });
  mounted.push(term.unmount);
  return term;
};

describe('ScanStatus', () => {
  it('says the disk is being scanned and turns its spinner', async () => {
    const term = show({ loading: true, progress: null, error: null, width: 79 });
    const first = term.frame();
    expect(first).toContain('Scanning your disk…');
    await new Promise((r) => setTimeout(r, 200));
    expect(term.frame()).toContain('Scanning your disk…');
    expect(term.frame()).not.toBe(first);
  });

  it('shows a bar and a count while checking remotes', () => {
    const term = show({ loading: false, progress: { done: 3, total: 6 }, error: null, width: 79 });
    expect(term.frame()).toMatch(/Checking remotes {2}█{15}░{15} {2}3\/6/);
  });

  it('shows the error, and nothing once the scan is done', () => {
    expect(show({ loading: false, progress: null, error: 'boom', width: 79 }).frame()).toContain(
      '✗ boom',
    );
    expect(show({ loading: false, progress: null, error: null, width: 79 }).frame().trim()).toBe(
      '',
    );
  });
});
