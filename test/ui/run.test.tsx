import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import type { Ctx } from '../../src/core/types.js';
import { runUi } from '../../src/ui/run.js';
import { makeHome, makeRepo } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

describe('runUi', () => {
  it('resolves on escape even while the scan never ends', async () => {
    const home = await makeHome();
    cleanups.push(home.cleanup);
    const repo = await makeRepo(dirname(home.paths.home));
    const session = join(home.paths.projectsDir, '-main');
    await mkdir(session, { recursive: true });
    await writeFile(join(session, 's.jsonl'), `${JSON.stringify({ cwd: repo.main })}\n`);
    let calls = 0;
    const ctx: Ctx = {
      paths: home.paths,
      settings: { ...DEFAULT_SETTINGS },
      now: () => new Date('2030-01-01T00:00:00Z'),
      run: () => {
        calls += 1;
        return new Promise(() => undefined);
      },
    };
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: () => undefined,
      ref: () => undefined,
      unref: () => undefined,
    });
    const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
    stdout.resume();
    // Ink wants tty streams; these fakes carry the parts it uses
    const done = runUi(ctx, {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      patchConsole: false,
    });
    while (calls === 0) await new Promise((r) => setTimeout(r, 10));
    stdin.write('\u001B');
    const code = await Promise.race([done, new Promise((r) => setTimeout(() => r('hung'), 3000))]);
    expect(code).toBe(0);
  });
});
