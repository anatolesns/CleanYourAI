import { afterEach, describe, expect, it } from 'vitest';
import { processInterrupt } from '../../src/core/interrupt.js';
import {
  ENTER,
  RIGHT,
  cleanups,
  exists,
  idOf,
  journal,
  openPreview,
  pushed,
  setup,
  until,
} from './clean-fixtures.js';

// Its own file: the process-wide interrupt stays requested once signalled
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

describe('clean flow: process signal', () => {
  it('a SIGTERM during a step lets it finish and journal, runs nothing else, then exits', async () => {
    const { ctx, repo, gate } = await setup();
    const paths = { a: await pushed(repo, 'a', true), b: await pushed(repo, 'b') };
    const ids = { a: await idOf(ctx, paths.a), b: await idOf(ctx, paths.b) };
    const { term, forceExit } = await openPreview(ctx, { [ids.b]: {}, [ids.a]: {} });
    gate.hold = true;
    await term.press(RIGHT, ENTER);
    await until(() => gate.held.length === 1, 'the first removal');
    processInterrupt.onSignal('SIGTERM');
    gate.held[0]?.();
    await until(() => forceExit.mock.calls.length > 0, 'the exit');
    expect(forceExit).toHaveBeenCalledWith(143, expect.stringContaining(`${ids.b}: interrupted`));
    expect(gate.held).toHaveLength(1);
    expect(await exists(paths.a)).toBe(false);
    expect(await exists(paths.b)).toBe(true);
    expect(await journal(ctx)).toEqual([['remove-worktree', ids.a]]);
  });
});
