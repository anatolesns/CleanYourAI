import type { Group, Item } from '../../src/core/types.js';

export function item(id: string, group: Group, sizeBytes = 5_000_000): Item {
  return {
    id,
    kind: 'worktree',
    path: `/w/${id}`,
    sizeBytes,
    partialSize: false,
    lastUsed: null,
    verdict: group === 'now' ? 'safe' : group === 'keep' ? 'keep' : 'check',
    evidence: [],
    group,
    blockers:
      group === 'soon'
        ? [{ check: 'idle', status: 'fail', text: 'used 5 d ago', remedies: ['ignore-age'] }]
        : [],
  };
}
