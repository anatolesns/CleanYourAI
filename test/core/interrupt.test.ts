import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { liveGroups, run } from '../../src/core/exec.js';
import { createInterrupt, listenStopSignals } from '../../src/core/interrupt.js';

function harness(waitFirst?: boolean) {
  const said: string[] = [];
  const exits: number[] = [];
  let kills = 0;
  const interrupt = createInterrupt({
    warn: (t) => said.push(t),
    exit: (c) => exits.push(c),
    kill: () => {
      kills++;
      return 1;
    },
    waitFirst,
  });
  return { interrupt, said, exits, kills: () => kills };
}

describe('child process tracker', () => {
  it('tracks live groups and kills them all', async () => {
    const pending = run('sh', ['-c', 'sleep 30 & wait'], { timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(liveGroups.size).toBe(1);
    const t0 = Date.now();
    expect(liveGroups.killAll()).toBe(1);
    const r = await pending;
    expect(r.code).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(liveGroups.size).toBe(0);
  });
});

describe('interrupt', () => {
  it('outside a critical step: kills children and exits 130 on SIGINT, 143 on SIGTERM', () => {
    const h = harness();
    h.interrupt.onSignal('SIGINT');
    h.interrupt.onSignal('SIGTERM');
    expect(h.exits).toEqual([130, 143]);
    expect(h.kills()).toBe(2);
    expect(h.said[0]).toMatch(/^cya: interrupted/);
  });

  it('SIGHUP is handled like SIGTERM and exits 129', async () => {
    const h = harness();
    let release = (): void => undefined;
    const step = h.interrupt.critical(
      () =>
        new Promise<string>((r) => {
          release = () => r('done');
        }),
    );
    h.interrupt.onSignal('SIGHUP');
    expect(h.exits).toEqual([]);
    expect(h.interrupt.stoppedBy()).toBe('SIGHUP');
    release();
    expect(await step).toBe('done');
    h.interrupt.onSignal('SIGHUP');
    expect(h.exits).toEqual([129]);
  });

  it('listens to SIGINT, SIGTERM and SIGHUP', () => {
    const h = harness();
    const proc = new EventEmitter();
    listenStopSignals(proc, h.interrupt);
    proc.emit('SIGHUP');
    proc.emit('SIGTERM');
    proc.emit('SIGINT');
    expect(h.exits).toEqual([129, 143, 130]);
  });

  it('inside a critical step: finishes it first, a second signal forces', async () => {
    const h = harness();
    let release = (): void => undefined;
    const step = h.interrupt.critical(
      () =>
        new Promise<string>((r) => {
          release = () => r('done');
        }),
    );
    h.interrupt.onSignal('SIGINT');
    expect(h.interrupt.requested()).toBe(true);
    expect(h.exits).toEqual([]);
    expect(h.kills()).toBe(0);
    expect(h.said[0]).toContain('finishing the current item');
    release();
    expect(await step).toBe('done');
    const forced = harness();
    const hang = forced.interrupt.critical(() => new Promise(() => undefined));
    forced.interrupt.onSignal('SIGINT');
    forced.interrupt.onSignal('SIGINT');
    expect(forced.exits).toEqual([130]);
    expect(forced.kills()).toBe(1);
    void hang;
  });

  it('a forced interrupt names the step in progress', () => {
    const h = harness();
    const hang = h.interrupt.critical(() => new Promise(() => undefined), 'w1 (/tmp/wt)');
    h.interrupt.onSignal('SIGINT');
    h.interrupt.onSignal('SIGINT');
    expect(h.said[1]).toContain('w1 (/tmp/wt)');
    expect(h.exits).toEqual([130]);
    void hang;
  });

  it('waitFirst: the first signal outside a step only asks to stop, the second forces', () => {
    const h = harness(true);
    h.interrupt.onSignal('SIGINT');
    expect(h.interrupt.requested()).toBe(true);
    expect(h.exits).toEqual([]);
    expect(h.kills()).toBe(0);
    expect(h.said[0]).toContain('finishing the current item');
    const hang = h.interrupt.critical(() => new Promise(() => undefined), 'w2 (/tmp/wt2)');
    h.interrupt.onSignal('SIGINT');
    expect(h.exits).toEqual([130]);
    expect(h.kills()).toBe(1);
    expect(h.said[1]).toContain('while cleaning w2 (/tmp/wt2)');
    void hang;
  });
});
