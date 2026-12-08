import type { Item } from '../core/types.js';

const quote = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  `'${s.replace(/[\x00-\x1f\x7f]/g, '?').replaceAll("'", "'\\''")}'`;

export function pushCommand(item: Item): string | null {
  if (item.worktree === undefined) return null;
  if (item.evidence.find((e) => e.check === 'pushed')?.status !== 'fail') return null;
  const { branch } = item.worktree;
  const target =
    branch === null
      ? `origin ${quote(`HEAD:refs/heads/cya/rescue/${item.id}`)}`
      : `-u origin ${quote(`HEAD:refs/heads/${branch}`)}`;
  return `git -C ${quote(item.path)} push ${target}`;
}
