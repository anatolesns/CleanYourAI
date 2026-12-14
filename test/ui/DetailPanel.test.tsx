import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import type { Item } from '../../src/core/types.js';
import { DetailPanel } from '../../src/ui/components/DetailPanel.js';

const chats = (over: Partial<Item>): Item => ({
  id: 'a',
  kind: 'session-dir',
  path: '/home/me/.claude/projects/-home-me--agent-worktrees-feat-1',
  cwd: '/home/me/.agent/worktrees/feat-1',
  sizeBytes: 28_000_000,
  partialSize: false,
  lastUsed: null,
  verdict: 'safe',
  evidence: [{ check: 'cwd', status: 'ok', detail: 'folder no longer exists' }],
  group: 'now',
  blockers: [],
  ...over,
});

describe('DetailPanel', () => {
  it('says why a chat history is safe, naming its folder once', () => {
    const frame = render(<DetailPanel item={chats({})} width={80} />).lastFrame() ?? '';
    expect(frame).toContain('Claude Code conversations run in /home/me/.agent/worktrees/feat-1');
    expect(frame).toContain('✓ that folder was deleted, so these chats are leftovers');
  });

  it('shows blockers instead of a reason when the item is not safe', () => {
    const frame =
      render(
        <DetailPanel
          item={chats({
            cwd: undefined,
            verdict: 'check',
            group: 'decide',
            blockers: [{ check: 'cwd', status: 'unknown', text: 'not recorded', remedies: [] }],
          })}
          width={80}
        />,
      ).lastFrame() ?? '';
    expect(frame).toContain('? not recorded');
    expect(frame).not.toContain('✓');
  });
});
