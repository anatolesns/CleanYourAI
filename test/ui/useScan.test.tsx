import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/config.js';
import { run } from '../../src/core/exec.js';
import type { Ctx, Runner } from '../../src/core/types.js';
import { scan } from '../../src/scan/index.js';
import { addSkip } from '../../src/state/skips.js';
import { useScan, type Scan } from '../../src/ui/hooks/useScan.js';
import { makeHome, makeRepo } from '../helpers/fixtures.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const OLD = new Date('2020-01-01T00:00:00Z');

async function aged(ctx: Ctx, name: string): Promise<string> {
  const dir = join(ctx.paths.claudeDir, 'debug', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'f'), 'x');
  await utimes(join(dir, 'f'), OLD, OLD);
  await utimes(dir, OLD, OLD);
  return dir;
}

async function setup() {
  const home = await makeHome();
  cleanups.push(home.cleanup);
  const pending: Array<() => void> = [];
  const gate: { holdList: boolean; held: Array<() => void> } = { holdList: false, held: [] };
  const runner: Runner = async (cmd, args, opts) => {
    if (gate.holdList && cmd === 'git' && args[0] === 'worktree' && args[1] === 'list') {
      await new Promise<void>((resolve) => gate.held.push(resolve));
    }
    if (cmd === 'gh' || cmd === 'glab') {
      return { code: 0, stdout: '[]', stderr: '', timedOut: false, missing: false };
    }
    if (cmd === 'git' && args.includes('fetch')) {
      await new Promise<void>((resolve) => pending.push(resolve));
    }
    return run(cmd, args, opts);
  };
  const ctx: Ctx = {
    paths: home.paths,
    settings: { ...DEFAULT_SETTINGS },
    now: () => new Date('2030-01-01T00:00:00Z'),
    run: runner,
  };
  const repo = await makeRepo(dirname(home.paths.home));
  const session = join(ctx.paths.projectsDir, '-main');
  await mkdir(session, { recursive: true });
  await writeFile(join(session, 's.jsonl'), `${JSON.stringify({ cwd: repo.main })}\n`);
  return { ctx, pending, gate };
}

let latest: Scan | null = null;

function Probe({ ctx }: { ctx: Ctx }) {
  const scan = useScan(ctx);
  latest = scan;
  return (
    <Text>
      {JSON.stringify({
        status: scan.status,
        ids: scan.items.map((i) => i.path.split('/').pop()).sort(),
        progress: scan.progress,
      })}
    </Text>
  );
}

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function mount(ctx: Ctx) {
  const view = render(<Probe ctx={ctx} />);
  cleanups.push(() => view.unmount());
  const frame = () => view.lastFrame() ?? '';
  return { view, frame };
}

describe('useScan', () => {
  it('rescans with the skipped items once asked to include them', async () => {
    const { ctx, pending } = await setup();
    await aged(ctx, 'first');
    await aged(ctx, 'second');
    const found = await scan(ctx, { offline: true });
    const hidden = found.items.find((i) => i.path.endsWith('first'));
    if (hidden === undefined) throw new Error('missing item');
    await addSkip(ctx.paths, hidden, ctx.now());
    const { frame } = mount(ctx);
    await until(() => pending.length === 1, 'the online fetch');
    expect(frame()).toContain('"ids":["second"]');
    expect(latest?.skipped).toBe(1);

    latest?.setIncludeSkipped(true);
    await until(() => frame().includes('"ids":["first","second"]'), 'the skipped item');
  });

  it('shows the offline scan, then replaces it with the online one with progress', async () => {
    const { ctx, pending } = await setup();
    await aged(ctx, 'first');
    const { view, frame } = mount(ctx);
    expect(frame()).toContain('"status":"loading"');

    await until(() => pending.length === 1, 'the online fetch');
    expect(frame()).toContain('"status":"ready"');
    expect(frame()).toContain('"ids":["first"]');
    expect(frame()).toContain('"progress":{"done":0,"total":0}');

    await aged(ctx, 'second');
    pending[0]?.();
    await until(() => frame().includes('"progress":null'), 'the online scan');
    expect(frame()).toContain('"ids":["first","second"]');
    expect(view.frames.some((f) => f.includes('"progress":{"done":1,"total":1}'))).toBe(true);
  });

  it('refreshes one item online and drops it when it is gone', async () => {
    const { ctx, pending } = await setup();
    const first = await aged(ctx, 'first');
    await aged(ctx, 'second');
    const { frame } = mount(ctx);
    await until(() => pending.length === 1, 'the online fetch');
    pending[0]?.();
    await until(() => frame().includes('"progress":null'), 'the online scan');

    await rm(first, { recursive: true });
    const id = latest?.items.find((i) => i.path === first)?.id ?? '';
    latest?.refresh(id);
    await until(() => frame().includes('"ids":["second"]'), 'the refreshed item');
    expect(pending).toHaveLength(1);
  });

  it('ignores an online scan overtaken by a newer one', async () => {
    const { ctx, pending } = await setup();
    await aged(ctx, 'first');
    const { frame } = mount(ctx);
    await until(() => pending.length === 1, 'the online fetch');
    pending[0]?.();
    await until(() => frame().includes('"progress":null'), 'the online scan');

    latest?.refresh();
    await until(() => pending.length === 2, 'the older refresh');
    const second = await aged(ctx, 'second');
    latest?.refresh();
    await until(() => pending.length === 3, 'the newer refresh');
    pending[2]?.();
    await until(() => frame().includes('"ids":["first","second"]'), 'the newer result');
    await until(() => frame().includes('"progress":null'), 'the newer scan end');

    await rm(second, { recursive: true });
    pending[1]?.();
    await new Promise((r) => setTimeout(r, 1000));
    expect(frame()).toContain('"ids":["first","second"]');
    expect(frame()).toContain('"progress":null');
  });

  it('keeps a single-item check over an older whole scan', async () => {
    const { ctx, pending, gate } = await setup();
    const first = await aged(ctx, 'first');
    await aged(ctx, 'second');
    const { frame } = mount(ctx);
    await until(() => pending.length === 1, 'the online fetch');
    pending[0]?.();
    await until(() => frame().includes('"progress":null'), 'the online scan');
    const id = latest?.items.find((i) => i.path === first)?.id ?? '';

    gate.holdList = true;
    latest?.refresh();
    await until(() => pending.length === 2, 'the whole refresh');
    pending[1]?.();
    await until(() => gate.held.length === 1, 'the whole scan past detection');
    gate.holdList = false;
    await new Promise((r) => setTimeout(r, 200));

    await rm(first, { recursive: true });
    latest?.refresh(id);
    await until(() => frame().includes('"ids":["second"]'), 'the single check');
    gate.held[0]?.();
    await until(() => frame().includes('"progress":null'), 'the whole scan end');
    await new Promise((r) => setTimeout(r, 300));
    expect(frame()).toContain('"ids":["second"]');
  });
});
