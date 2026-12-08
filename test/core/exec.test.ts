import { describe, expect, it } from 'vitest';
import { exitAfter, GIT_ENV, liveGroups, run } from '../../src/core/exec.js';

describe('run', () => {
  it('never throws and reports missing binaries', async () => {
    const r = await run('definitely-not-a-binary-xyz', []);
    expect(r.missing).toBe(true);
    expect(r.code).toBeNull();
  });

  it('kills on timeout', async () => {
    const r = await run('sleep', ['5'], { timeoutMs: 100 });
    expect(r.timedOut).toBe(true);
    expect(r.missing).toBe(false);
  });

  it('kills the whole process group on timeout', async () => {
    const t0 = Date.now();
    const r = await run('sh', ['-c', 'sleep 30 & wait'], { timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('passes args verbatim, without a shell', async () => {
    const r = await run('printf', ['%s', '-home-a b;echo pwned']);
    expect(r.stdout).toBe('-home-a b;echo pwned');
    expect(r.code).toBe(0);
  });

  it('reports exit code and stderr', async () => {
    const r = await run('sh', ['-c', 'echo oops >&2; exit 3']);
    expect(r.code).toBe(3);
    expect(r.stderr).toBe('oops\n');
  });

  it('exposes non-interactive git env', () => {
    expect(GIT_ENV.GIT_TERMINAL_PROMPT).toBe('0');
    expect(GIT_ENV.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(GIT_ENV.LC_ALL).toBe('C');
  });

  it('does not flag timeout on output overflow', async () => {
    const r = await run('head', ['-c', '70000000', '/dev/zero']);
    expect(r.timedOut).toBe(false);
    expect(r.code).toBeNull();
  });

  it('merges the passed env over the current one', async () => {
    const r = await run('sh', ['-c', 'printf "%s|%s" "$CYA_X" "${PATH:+set}"'], {
      env: { CYA_X: 'v' },
    });
    expect(r.stdout).toBe('v|set');
  });

  it('GIT_ENV drops inherited repository variables from the child env', async () => {
    const names = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'];
    const saved = names.map((n) => process.env[n]);
    for (const n of names) process.env[n] = '/elsewhere';
    try {
      const r = await run('env', [], { env: GIT_ENV });
      for (const n of names) expect(r.stdout).not.toContain(`${n}=`);
      expect(r.stdout).toContain('GIT_TERMINAL_PROMPT=0');
    } finally {
      for (const [i, n] of names.entries()) {
        const v = saved[i];
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  });
});

describe('exitAfter', () => {
  it('kills the live child groups before exiting with the code', async () => {
    const t0 = Date.now();
    const child = run('sh', ['-c', 'sleep 30 & wait'], { timeoutMs: 60_000 });
    while (liveGroups.size === 0) await new Promise((r) => setTimeout(r, 5));
    const codes: number[] = [];
    exitAfter(3, (code) => codes.push(code));
    expect(codes).toEqual([3]);
    expect((await child).code).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
