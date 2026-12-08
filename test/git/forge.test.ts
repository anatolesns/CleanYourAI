import { describe, expect, it } from 'vitest';
import type { RunResult, Runner } from '../../src/core/types.js';
import { forgeStatus, parseRemote } from '../../src/git/forge.js';

const ok = (stdout: string): RunResult => ({
  code: 0,
  stdout,
  stderr: '',
  timedOut: false,
  missing: false,
});

function fake(
  result: RunResult,
): Runner & { calls: { cmd: string; args: string[]; timeoutMs?: number }[] } {
  const calls: { cmd: string; args: string[]; timeoutMs?: number }[] = [];
  const runner: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, timeoutMs: opts?.timeoutMs });
    return result;
  };
  return Object.assign(runner, { calls });
}

describe('parseRemote', () => {
  it('parses ssh and https remotes', () => {
    expect(parseRemote('git@github.com:org/repo.git')).toEqual({
      host: 'github.com',
      path: 'org/repo',
    });
    expect(parseRemote('https://gitlab.example.io/a/b/c.git')).toEqual({
      host: 'gitlab.example.io',
      path: 'a/b/c',
    });
    expect(parseRemote('ssh://git@host:2222/a/b.git')).toEqual({ host: 'host', path: 'a/b' });
    expect(parseRemote('/local/path')).toBeNull();
  });
});

describe('forgeStatus', () => {
  it('github open PR wins over merged', async () => {
    const run = fake(
      ok(
        JSON.stringify([
          { state: 'MERGED', number: 7, url: 'u7' },
          { state: 'OPEN', number: 42, url: 'u42' },
        ]),
      ),
    );
    expect(await forgeStatus(run, 'git@github.com:o/r.git', 'b')).toEqual({
      forge: 'github',
      state: 'open',
      ref: '#42',
      url: 'u42',
    });
    expect(run.calls).toEqual([
      {
        cmd: 'gh',
        args: [
          'pr',
          'list',
          '--repo',
          'o/r',
          '--head',
          'b',
          '--state',
          'all',
          '--json',
          'number,state,url',
          '--limit',
          '5',
        ],
        timeoutMs: 15_000,
      },
    ]);
  });

  it('merged wins over closed', async () => {
    const run = fake(
      ok(
        JSON.stringify([
          { state: 'CLOSED', number: 1 },
          { state: 'MERGED', number: 2 },
        ]),
      ),
    );
    expect(await forgeStatus(run, 'git@github.com:o/r.git', 'b')).toMatchObject({
      state: 'merged',
      ref: '#2',
    });
  });

  it('gitlab merged MR on a self-hosted host', async () => {
    const run = fake(ok(JSON.stringify([{ state: 'merged', iid: 17, web_url: 'w' }])));
    expect(await forgeStatus(run, 'git@git.corp.io:a/b/c.git', 'feat/x')).toEqual({
      forge: 'gitlab',
      state: 'merged',
      ref: '!17',
      url: 'w',
    });
    expect(run.calls[0]).toMatchObject({
      cmd: 'glab',
      args: [
        'mr',
        'list',
        '-R',
        'https://git.corp.io/a/b/c',
        '--source-branch',
        'feat/x',
        '--all',
        '--output',
        'json',
      ],
    });
  });

  it('gitlab opened state maps to open', async () => {
    const run = fake(ok(JSON.stringify([{ state: 'opened', iid: 3 }])));
    expect(await forgeStatus(run, 'https://gitlab.com/a/b.git', 'b')).toMatchObject({
      state: 'open',
      ref: '!3',
    });
  });

  it('no PR -> none', async () => {
    expect(await forgeStatus(fake(ok('[]')), 'git@github.com:o/r.git', 'b')).toEqual({
      forge: 'github',
      state: 'none',
      ref: null,
      url: null,
    });
  });

  it('missing gh -> unknown', async () => {
    const run = fake({ code: null, stdout: '', stderr: '', timedOut: false, missing: true });
    expect(await forgeStatus(run, 'git@github.com:o/r.git', 'b')).toMatchObject({
      forge: 'github',
      state: 'unknown',
    });
  });

  it('timeout -> unknown', async () => {
    const run = fake({ code: null, stdout: '', stderr: '', timedOut: true, missing: false });
    expect(await forgeStatus(run, 'git@github.com:o/r.git', 'b')).toMatchObject({
      state: 'unknown',
    });
  });

  it('non-zero exit and unreadable JSON -> unknown', async () => {
    const failed = fake({ code: 1, stdout: '[]', stderr: 'auth', timedOut: false, missing: false });
    expect(await forgeStatus(failed, 'git@github.com:o/r.git', 'b')).toMatchObject({
      state: 'unknown',
    });
    expect(await forgeStatus(fake(ok('not json')), 'git@github.com:o/r.git', 'b')).toMatchObject({
      state: 'unknown',
    });
    expect(await forgeStatus(fake(ok('{"a":1}')), 'git@github.com:o/r.git', 'b')).toMatchObject({
      state: 'unknown',
    });
  });

  it('detached head or no remote -> unknown without calling the forge', async () => {
    const run = fake(ok('[]'));
    expect(await forgeStatus(run, 'git@github.com:o/r.git', null)).toMatchObject({
      state: 'unknown',
    });
    expect(await forgeStatus(run, null, 'b')).toEqual({
      forge: null,
      state: 'unknown',
      ref: null,
      url: null,
    });
    expect(run.calls).toHaveLength(0);
  });
});
