import stringWidth from 'string-width';
import { afterEach, describe, expect, it } from 'vitest';
import type { Blocker, Group, Item } from '../../src/core/types.js';
import { MainScreen } from '../../src/ui/components/MainScreen.js';
import { useUi } from '../../src/ui/hooks/useUi.js';
import { BIG, BIG_WIDTH, drawMascot, type Pose } from '../../src/ui/mascot.js';
import { moodOf } from '../../src/ui/state/mascot.js';
import { mountInTerminal } from './terminal.js';

const MB = 1_000_000;
const UP = '\u001B[A';
const DOWN = '\u001B[B';
const LEFT = '\u001B[D';
const SPACE = ' ';
const RIGHT = '\u001B[C';
// fold the safe group open at start, then open the recently used one
const OPEN_SOON = [LEFT, DOWN, RIGHT];

function make(
  id: string,
  group: Group,
  sizeBytes: number,
  blockers: Blocker[] = [],
  kind: Item['kind'] = 'worktree',
): Item {
  return {
    id,
    kind,
    path: `/home/me/.agent/worktrees/${id}`,
    sizeBytes,
    partialSize: false,
    lastUsed: null,
    verdict: group === 'now' ? 'safe' : group === 'keep' ? 'keep' : 'check',
    evidence: [],
    group,
    blockers,
  };
}

const idle = (daysLeft: number): Blocker => ({
  check: 'idle',
  status: 'fail',
  text: 'used 5 d ago, cya waits 7 days after last use',
  remedies: ['ignore-age'],
  daysLeft,
});
const review: Blocker = {
  check: 'review',
  status: 'unknown',
  text: 'MR state unknown',
  remedies: [],
};

const sample: Item[] = [
  ...Array.from({ length: 5 }, (_, i) => make(`orphan-${i}`, 'now', 8_800_000, [], 'session-dir')),
  make('feat-3737-55dc50', 'soon', 677 * MB, [idle(2)]),
  make('feat-3737-5ac1ca', 'soon', 676 * MB, [idle(2), review]),
  ...Array.from({ length: 157 }, (_, i) =>
    make(`aged-${i}`, 'soon', 60_000, [idle(2)], 'claude-aged'),
  ),
  make('maybe-1', 'decide', 450 * MB, [review]),
  make('maybe-2', 'decide', 450 * MB, [review]),
  make('risky', 'risk', 3400 * MB),
  make('kept', 'keep', 569 * MB),
];

function Harness({
  items,
  total = 9,
  status = 'ready',
  jump = false,
}: {
  items: Item[];
  total?: number;
  status?: 'loading' | 'ready';
  jump?: boolean;
}) {
  const { state, rows } = useUi(items, 0, () => undefined);
  const scan = {
    status,
    items,
    skipped: 0,
    progress: { done: total === 0 ? 0 : 2, total },
    error: null,
  };
  // a still pose: the mood follows the cursor, the clock is tested in useMascotPose
  const pose: Pose = { mood: moodOf(rows[state.cursor]), antenna: 'right', blink: false, jump };
  return <MainScreen scan={scan} state={state} rows={rows} pose={pose} />;
}

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
});

function open(items: Item[], columns = 100, rows = 30) {
  const term = mountInTerminal(<Harness items={items} />, { columns, rows });
  mounted.push(term.unmount);
  return term;
}

describe('MainScreen', () => {
  it('opens only the safe to delete group at start', () => {
    const frame = open(sample).frame();
    expect(frame).toMatch(/> ● Safe to delete +44 MB\n.*chat history +orphan-0/);
    expect(frame).toMatch(/◐ Used recently: safe to delete later +[\d.]+ GB +▸ 159 items/);
    expect(frame).not.toContain('feat-3737-55dc50');
  });

  it('shows the groups, totals, small row, commands and progress of the sample screen', async () => {
    const term = open(sample);
    await term.press(...OPEN_SOON);
    const frame = term.frame();
    expect(frame).toContain('6.3 GB found');
    expect(frame).toMatch(/Checking remotes +█+░+ +2\/9/);
    expect(frame).toContain('● Safe to delete');
    expect(frame).toContain('▸ 5 items');
    expect(frame).toContain('◐ Used recently: safe to delete later');
    expect(frame).toMatch(/worktree {7}feat-3737-55dc50 +677 MB · used 5 d ago · safe in 2 d/);
    expect(frame).toContain('+ 157 small Claude files · 9.4 MB');
    expect(frame).toContain('◐ Check before deleting');
    expect(frame).toContain('○ Risky: work could be lost');
    expect(frame).toContain('✕ Keep: still needed');
    expect(frame).toContain('[ Clean selection (0 items · 0 B) ]');
    expect(frame).toContain('[ Check all online again ]');
  });

  it('selects an item with space and updates the selection', async () => {
    const term = open(sample);
    await term.press(...OPEN_SOON, DOWN, SPACE);
    expect(term.frame()).toMatch(/> {3}\[x\] worktree +feat-3737-55dc50/);
    expect(term.frame()).toContain('Selected: 1 item · 677 MB');
    expect(term.frame()).toContain('Clean selection (1 item · 677 MB)');
    expect(term.frame()).toContain('(age ignored)');
  });

  it('shows the blockers of the item under the cursor in the detail panel', async () => {
    const term = open(sample);
    await term.press(...OPEN_SOON, DOWN, DOWN);
    const frame = term.frame();
    expect(frame).toContain('/home/me/.agent/worktrees/feat-3737-5ac1ca');
    expect(frame).toContain('✗ used 5 d ago, cya waits 7 days after last use');
    expect(frame).toContain('? MR state unknown');
  });

  it('prints the footer with the four keys and no letter shortcut', () => {
    const frame = open(sample).frame();
    expect(frame).toContain('↑↓ move   ←→ fold   space select   enter actions   esc quit');
    expect(frame).not.toMatch(/\([a-z]\)|\[[a-z]\](?!\w)/);
  });

  it('keeps the cursor row visible in a 183-item list, going down, up and after a fold', async () => {
    const many = Array.from({ length: 183 }, (_, i) =>
      make(`wt-${String(i).padStart(3, '0')}`, 'soon', (500 - i) * MB, [idle(3)]),
    );
    const term = open(many, 100, 30);
    await term.press(RIGHT);
    const lines = (term.frame().match(/\n/g) ?? []).length + 1;
    expect(lines).toBeLessThan(30);
    await term.press(...Array<string>(60).fill(DOWN));
    expect(term.frame()).toMatch(/> {3}\[ \] worktree +wt-059/);
    await term.press(...Array<string>(40).fill(UP));
    expect(term.frame()).toMatch(/> {3}\[ \] worktree +wt-019/);
    await term.press(...Array<string>(50).fill(DOWN), LEFT);
    expect(term.frame()).toMatch(/> ◐ Used recently: safe to delete later/);
    expect(term.frame()).toContain('CleanYourAI');
  });

  it('shows the check count only once there is something to count', () => {
    const term = mountInTerminal(<Harness items={sample} total={0} />, { columns: 100, rows: 30 });
    mounted.push(term.unmount);
    expect(term.frame()).toContain('Checking remotes…');
    expect(term.frame()).not.toContain('0/0');
  });

  it('swaps the screen for a notice under 80 columns and comes back when widened', async () => {
    const term = open(sample, 70);
    expect(term.frame()).toContain('Please widen the terminal to at least 80 columns');
    expect(term.frame()).not.toContain('found');
    term.resize(100, 30);
    await new Promise((r) => setTimeout(r, 50));
    expect(term.frame()).toContain('6.3 GB found');
    expect(term.frame()).not.toContain('Please widen');
  });

  it('never overflows the width and truncates long paths in the middle', async () => {
    const long = make('x', 'soon', 5 * MB, [idle(1)]);
    long.path = `/home/me/${'deep/'.repeat(30)}final-dir`;
    const term = open([long], 80);
    expect(
      term
        .frame()
        .split('\n')
        .every((l) => l.length <= 80),
    ).toBe(true);
  });

  it('replaces control characters in names, paths and blocker texts', async () => {
    const evil = make('x', 'soon', 5 * MB, [
      {
        check: 'idle',
        status: 'fail',
        text: 'bad\u001B]0;title\u0007 text',
        remedies: [],
        daysLeft: 1,
      },
    ]);
    evil.path = '/w/evil\u001B[2Jname\u0085';
    const term = open([evil]);
    await term.press(RIGHT, DOWN);
    const frame = term.frame();
    expect(frame).toContain('evil?[2Jname?');
    expect(frame).toContain('bad?]0;title? text');
    expect(frame.replaceAll('\n', '')).not.toMatch(/\p{Cc}/u);
  });

  it('shows a notice under 16 rows and a screen that fits at 16 rows', async () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      make(`wt-${String(i).padStart(2, '0')}`, 'soon', (500 - i) * MB, [idle(3)]),
    );
    const short = open(many, 100, 15);
    expect(short.frame()).toContain('Please enlarge the terminal (at least 80x16)');
    expect(short.frame()).not.toContain('found');
    short.resize(100, 16);
    await short.press();
    await new Promise((r) => setTimeout(r, 50));
    await short.press(RIGHT, ...Array<string>(20).fill(DOWN));
    expect(short.frame()).toMatch(/> {3}\[ \] worktree +wt-19/);
    expect((short.frame().match(/\n/g) ?? []).length + 1).toBeLessThan(16);
  });

  it('keeps every line within the terminal width with wide characters', async () => {
    const wide = make('x', 'soon', 5 * MB, [
      { check: 'idle', status: 'fail', text: '使用中'.repeat(40), remedies: [], daysLeft: 1 },
    ]);
    wide.path = `/home/me/${'日本語-😀/'.repeat(20)}終わり`;
    const term = open([wide], 80);
    await term.press(RIGHT, DOWN);
    const lines = term.frame().split('\n');
    expect(lines.every((l) => stringWidth(l) <= 80)).toBe(true);
    expect(term.frame()).toContain('…');
    expect(term.frame()).not.toContain('\uFFFD');
  });

  it('shows the splash while the first scan has no item', () => {
    const term = mountInTerminal(<Harness items={[]} total={0} status="loading" />, {
      columns: 100,
      rows: 30,
    });
    mounted.push(term.unmount);
    const frame = term.frame();
    expect(frame).toContain(BIG[1]?.trim());
    expect(frame).toContain('CleanYourAI');
    expect(frame).toContain('Checking remotes…');
    expect(frame).not.toContain('found');
  });

  it('leaves the splash as soon as items arrive while remotes are still checked', () => {
    const term = mountInTerminal(<Harness items={sample} status="loading" />, {
      columns: 100,
      rows: 30,
    });
    mounted.push(term.unmount);
    expect(term.frame()).toContain('6.3 GB found');
    expect(term.frame()).toContain('● Safe to delete');
    // the splash title stands alone on its line
    expect(term.frame()).not.toMatch(/^\s+CleanYourAI\s*$/m);
  });

  it('fills the whole terminal with the splash, hiding what was above', () => {
    for (const [columns, rows] of [
      [80, 16],
      [117, 40],
    ] as const) {
      const term = mountInTerminal(<Harness items={[]} total={0} status="loading" />, {
        columns,
        rows,
      });
      mounted.push(term.unmount);
      const lines = term.frame().split('\n');
      expect(lines).toHaveLength(rows - 1);
      expect(term.frame()).toContain(BIG[1]?.trim());
      expect(lines.every((l) => stringWidth(l) <= columns)).toBe(true);
    }
  });

  // the six lines of the robot's body, then the detail rule holding its feet
  const robot = (frame: string) => {
    const lines = frame.split('\n');
    const rule = lines.findIndex((l) => l.includes('─'.repeat(20)));
    return { lines, body: lines.slice(rule - 6, rule), rule: lines[rule] ?? '' };
  };
  const col = (line: string, part: string) => stringWidth(line.slice(0, line.indexOf(part)));
  const feet = (BIG.at(-1) ?? '').replaceAll(' ', '─');
  const whole = (frame: string, mood: Pose['mood']) => {
    const drawing = drawMascot({ mood, antenna: 'right', blink: false, jump: false });
    const { body, rule } = robot(frame);
    body.forEach((line, i) =>
      expect(line.trimEnd().endsWith(drawing[i]?.trimEnd() ?? '?')).toBe(true),
    );
    expect(rule.endsWith(feet)).toBe(true);
    // every body line starts at the column where the feet start in the rule
    const left = stringWidth(rule) - BIG_WIDTH;
    body.forEach((line, i) => {
      const drawn = drawing[i] ?? '';
      expect(col(line, drawn.trim()) - (drawn.length - drawn.trimStart().length)).toBe(left);
    });
  };

  it('keeps the large robot on the detail rule after the scan', async () => {
    const term = open(sample);
    await term.press(...OPEN_SOON, DOWN);
    whole(term.frame(), 'sleepy');
  });

  it('stays whole under a long list at 80 columns', async () => {
    const many = Array.from({ length: 183 }, (_, i) =>
      make(`wt-${String(i).padStart(3, '0')}`, 'soon', (500 - i) * MB, [
        { ...idle(3), text: `used 5 d ago; ${'a very long reason '.repeat(5)}` },
      ]),
    );
    const term = open(many, 80, 24);
    await term.press(RIGHT, ...Array<string>(20).fill(DOWN));
    const { lines, body } = robot(term.frame());
    expect(lines.every((l) => stringWidth(l) <= 80)).toBe(true);
    expect(body[3]).toMatch(/wt-\d+.*▐ ▀▀ {3}▀▀ ▌\s*$/);
    whole(term.frame(), 'sleepy');
  });

  it('fits whole in the smallest terminal, over the title when it must', async () => {
    const term = open(sample, 80, 16);
    await term.press(...OPEN_SOON);
    whole(term.frame(), 'sleepy');
    expect(term.frame().split('\n').length).toBeLessThan(16);
  });

  it('shows with a list shorter than the screen', () => {
    whole(open([make('only', 'now', 5 * MB)]).frame(), 'neutral');
  });

  it('looks worried on a risky item and neutral on a safe one', async () => {
    const term = open([make('safe', 'now', 5 * MB), make('risky', 'risk', 5 * MB)]);
    whole(term.frame(), 'neutral');
    // group:now, item:safe, group:risk
    await term.press(DOWN, DOWN);
    whole(term.frame(), 'worried');
  });

  it('jumps without moving anything else', () => {
    const term = mountInTerminal(<Harness items={sample} jump />, { columns: 80, rows: 16 });
    mounted.push(term.unmount);
    const { lines, body, rule } = robot(term.frame());
    expect(lines.every((l) => stringWidth(l) <= 80)).toBe(true);
    expect(rule).not.toContain('▀');
    expect(body[0]).toContain('▗▄▄▄█▄▄▄▖');
  });
});
