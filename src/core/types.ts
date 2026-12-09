export type Verdict = 'safe' | 'check' | 'keep';

export type ItemKind =
  'worktree' | 'session-dir' | 'claude-aged' | 'claude-tmp' | 'git-temp' | 'user-dir';

export interface Evidence {
  check: string;
  status: 'ok' | 'fail' | 'unknown';
  detail: string;
  entries?: string[];
}

export type Group = 'now' | 'soon' | 'decide' | 'risk' | 'keep';

export type Remedy =
  'check-online' | 'ignore-age' | 'keep-files' | 'mark-rebuildable' | 'show-push' | 'show-process';

export interface Blocker {
  check: string;
  status: 'fail' | 'unknown';
  text: string;
  remedies: Remedy[];
  entries?: string[];
  daysLeft?: number;
}

export interface WorktreeInfo {
  repoPath: string | null;
  remoteUrl: string | null;
  branch: string | null;
  head: string;
}

export interface Item {
  id: string;
  kind: ItemKind;
  path: string;
  sizeBytes: number;
  partialSize: boolean;
  lastUsed: string | null;
  verdict: Verdict;
  evidence: Evidence[];
  worktree?: WorktreeInfo;
  sessionDirs?: string[];
  // session-dir and claude-tmp: the project folder they belong to
  cwd?: string;
  group?: Group;
  blockers?: Blocker[];
}

export interface Paths {
  home: string;
  claudeDir: string;
  projectsDir: string;
  tmpRoots: string[];
  uid: number;
  configFile: string;
  dataDir: string;
}

export interface Settings {
  sources: string[];
  worktreeDays: number;
  agedDays: number;
  quarantineDays: number;
  archiveDays: number;
  skipDays: number;
  rebuildable: string[];
}

export type RunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  missing: boolean;
};

export type Runner = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv },
) => Promise<RunResult>;

export interface Ctx {
  paths: Paths;
  settings: Settings;
  now: () => Date;
  run: Runner;
}
