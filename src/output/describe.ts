import { basename, dirname, sep } from 'node:path';
import type { Item } from '../core/types.js';
import { encodeProjectPath } from '../detect/claude-projects.js';

type Described = Pick<Item, 'kind' | 'path' | 'worktree' | 'cwd'>;

const AGED: Record<string, { label: string; text: string }> = {
  'file-history': {
    label: 'edit backup',
    text: 'Copies of files Claude Code edited, kept to undo its changes',
  },
  'shell-snapshots': {
    label: 'shell snapshot',
    text: 'Copy of your shell setup Claude Code saved for one session',
  },
  debug: { label: 'debug log', text: 'Claude Code debug log of a past session' },
  todos: { label: 'todo list', text: 'Task list of a past Claude Code session' },
  'paste-cache': { label: 'pasted text', text: 'Text you pasted into Claude Code' },
  'session-env': {
    label: 'session env',
    text: 'Environment Claude Code saved for one session',
  },
};

const UUID = /^([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.\w+)?$/i;

const agedFolder = (item: Described) => AGED[basename(dirname(item.path))];

const isClone = (item: Described): boolean => item.worktree?.repoPath === item.path;

// Repo that holds a .git/objects temp file
const repoOf = (path: string): string => path.slice(0, path.lastIndexOf(`${sep}.git${sep}`));

// Claude names some folders after an encoded path: -home-me-dev-app
function decoded(name: string, home: string): string {
  const prefix = `${encodeProjectPath(home)}-`;
  return name.startsWith(prefix) ? `~/${name.slice(prefix.length).replace(/^-/, '.')}` : name;
}

export const LABEL_WIDTH = 14;

export function kindLabel(item: Described): string {
  switch (item.kind) {
    case 'worktree':
      return isClone(item) ? 'git clone' : 'worktree';
    case 'session-dir':
      return 'chat history';
    case 'claude-aged':
      return agedFolder(item)?.label ?? 'Claude file';
    case 'claude-tmp':
      return 'Claude temp';
    case 'git-temp':
      return 'git temp';
    case 'user-dir':
      return 'folder';
  }
}

export function displayName(item: Described, home: string): string {
  switch (item.kind) {
    case 'session-dir':
      return item.cwd === undefined ? decoded(basename(item.path), home) : basename(item.cwd);
    case 'git-temp':
      return basename(repoOf(item.path));
    case 'claude-tmp': {
      const name = basename(item.path);
      if (item.cwd !== undefined) return `for ${basename(item.cwd)}`;
      const project = decoded(name, home);
      return project === name ? name : `for ${project}`;
    }
    default: {
      const name = basename(item.path);
      const id = UUID.exec(name);
      return id === null ? name : `${id[1]}…${id[2] ?? ''}`;
    }
  }
}

export function kindText(item: Described): string {
  switch (item.kind) {
    case 'worktree': {
      const branch = item.worktree?.branch;
      const what = isClone(item)
        ? 'Git clone: a full copy of a repo'
        : 'Git worktree: an extra checkout of a repo';
      return branch === null || branch === undefined ? what : `${what}, branch ${branch}`;
    }
    case 'session-dir':
      return item.cwd === undefined
        ? 'Claude Code conversations'
        : `Claude Code conversations run in ${item.cwd}`;
    case 'claude-aged':
      return agedFolder(item)?.text ?? 'File Claude Code keeps in ~/.claude';
    case 'claude-tmp':
      return item.cwd === undefined
        ? 'Temporary files from Claude Code commands, in /tmp'
        : `Claude Code temp files from work in ${item.cwd} (the project is not touched)`;
    case 'git-temp':
      return `Unfinished git download left in ${repoOf(item.path)}`;
    case 'user-dir':
      return 'Folder in a source you added with cya add';
  }
}

// Why a safe item can go, when the description alone does not say it
export function safeReason(
  item: Pick<Item, 'kind' | 'verdict' | 'cwd' | 'evidence'>,
): string | null {
  if (item.verdict !== 'safe' || item.kind !== 'session-dir' || item.cwd === undefined) return null;
  const memory = item.evidence.some((e) => e.check === 'memory');
  return `that folder was deleted, so these chats are leftovers${memory ? ' (memory is kept)' : ''}`;
}
