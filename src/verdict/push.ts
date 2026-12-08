import type { Item } from '../core/types.js';

const quote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

export function pushCommand(item: Item): string | null {
  if (item.worktree === undefined) return null;
  if (item.evidence.find((e) => e.check === 'pushed')?.status !== 'fail') return null;
  const { branch } = item.worktree;
  const target =
    branch === null
      ? `origin HEAD:refs/heads/cya/rescue/${item.id}`
      : `-u origin ${/^[\w./@+-]+$/.test(branch) ? branch : quote(branch)}`;
  return `git -C ${quote(item.path)} push ${target}`;
}
