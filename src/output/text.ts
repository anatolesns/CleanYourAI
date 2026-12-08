import type { CleanPlan, CleanStep } from '../actions/clean/index.js';
import { keptEntries } from '../actions/keep-files.js';
import type { Item } from '../core/types.js';
import type { ScanResult } from '../scan/index.js';
import { formatElapsed } from '../verdict/aged.js';
import { pushCommand } from '../verdict/push.js';

const UNITS = ['B', 'kB', 'MB', 'GB', 'TB'];

export function formatBytes(n: number): string {
  let value = n;
  let unit = 0;
  const shown = (): string =>
    unit === 0 || value >= 10 ? Math.round(value).toString() : value.toFixed(1);
  while (unit < UNITS.length - 1 && Number(shown()) >= 1000) {
    value /= 1000;
    unit++;
  }
  return `${shown()} ${UNITS[unit]}`;
}

export function formatAge(d: Date | null, now: Date): string {
  if (d === null) return 'unknown';
  const minutes = Math.max(0, Math.floor((now.getTime() - d.getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

const size = (i: Item): string => `${formatBytes(i.sizeBytes)}${i.partialSize ? '+' : ''}`;

const age = (i: Item, now: Date): string =>
  formatAge(i.lastUsed === null ? null : new Date(i.lastUsed), now);

const mark = (status: 'ok' | 'fail' | 'unknown'): string =>
  status === 'ok' ? 'ok  ' : status === 'fail' ? 'FAIL' : '??  ';

export function renderItem(i: Item, now: Date = new Date()): string {
  const lines = [
    `${i.id}  ${i.kind}  -> ${i.verdict}`,
    `  path:      ${i.path}`,
    `  size:      ${size(i)}${i.partialSize ? ' (partial, some files unreadable)' : ''}`,
    `  last used: ${age(i, now)}`,
  ];
  if (i.worktree?.branch != null) lines.push(`  branch:    ${i.worktree.branch}`);
  if (i.worktree?.repoPath != null) lines.push(`  repo:      ${i.worktree.repoPath}`);
  const push = pushCommand(i);
  if (push !== null) lines.push(`  push:      ${push}`);
  for (const dir of i.sessionDirs ?? []) lines.push(`  session:   ${dir}`);
  for (const e of i.evidence) lines.push(`  [${mark(e.status)}] ${e.check}: ${e.detail}`);
  return lines.join('\n');
}

export function renderScan(r: ScanResult, opts: { offline?: boolean } = {}): string {
  const now = new Date(r.generatedAt);
  const lines: string[] = [];
  if (r.items.length === 0) lines.push('Nothing found.');
  const width = Math.max(0, ...r.items.map((i) => i.id.length));
  for (const i of r.items) {
    lines.push(
      `${i.id.padEnd(width)}  ${size(i).padStart(8)}  used ${age(i, now).padEnd(8)}  ${i.kind.padEnd(11)} ${i.path}  -> ${i.verdict}`,
    );
  }
  const total = r.items.reduce((sum, i) => sum + i.sizeBytes, 0);
  lines.push('', `${r.items.length} items, ${formatBytes(total)} in total`);
  if (r.skipped > 0) lines.push(`${r.skipped} skipped items hidden (use --all to show them)`);
  lines.push(
    r.archives.error === undefined
      ? `Archives: ${r.archives.count} (${formatBytes(r.archives.bytes)})`
      : `Archives: unavailable (${r.archives.error})`,
  );
  if (opts.offline === true) {
    for (const [repo, at] of Object.entries(r.lastFetch)) {
      lines.push(
        `Last fetch ${repo}: ${at === null ? 'never' : `${formatAge(new Date(at), now)} (${at})`}`,
      );
    }
  }
  return lines.join('\n');
}

export function renderStep(s: CleanStep, now: Date, quarantineDays: number): string[] {
  const { item } = s;
  const lines = [
    `${item.id}  ${size(item)}  ${s.action}  [${item.verdict}]`,
    `  path: ${item.path}`,
  ];
  if (s.needsItemConfirm) lines.push('  needs your confirmation for this item');
  // An ignored age is a known one: the plan refuses to ignore an unknown last use
  if (s.ignoreAge && item.lastUsed !== null) {
    const ms = now.getTime() - Date.parse(item.lastUsed);
    lines.push(`  age ignored (used ${formatElapsed(ms)} ago)`);
  }
  if (s.keepFiles) {
    const kept = `${formatBytes(s.keptBytes)}, ${quarantineDays} d`;
    lines.push(`  keeps ${keptEntries(item).join(', ')} (${kept})`);
  }
  if (s.notRestored !== null)
    lines.push(`  WARNING: restore will not bring back: ${s.notRestored}`);
  else if (!s.restorable) lines.push('  WARNING: this item cannot be restored once removed');
  if (s.memory !== null) {
    lines.push(
      s.memory.target === null
        ? '  memory: nowhere to merge, it stays pinned in the archive'
        : `  memory: merge ${s.memory.copies.length} file(s) into ${s.memory.target}`,
    );
    for (const c of s.memory.copies) lines.push(`    ${c.from} -> ${c.to}`);
  }
  const branch = item.worktree?.branch;
  if (s.deleteBranch && branch != null)
    lines.push(`  branch ${branch} will be deleted (its tip is on a remote)`);
  else if (
    branch != null &&
    s.action === 'remove-worktree' &&
    item.evidence.some((e) => e.check === 'pushed' && e.status === 'fail')
  )
    lines.push(`  branch ${branch} kept: its commits exist only on this machine`);
  if (s.rescueBranch !== null) lines.push(`  rescue branch ${s.rescueBranch} keeps the commits`);
  for (const e of item.evidence.filter((e) => e.status !== 'ok')) {
    lines.push(`  ${e.status === 'fail' ? '!' : '?'} ${e.check}: ${e.detail}`);
  }
  return lines;
}

export function renderPlan(p: CleanPlan, now: Date, quarantineDays: number): string {
  const lines: string[] = [];
  for (const s of p.steps) lines.push(...renderStep(s, now, quarantineDays), '');
  if (p.refused.length > 0) {
    lines.push('Refused:');
    for (const r of p.refused) lines.push(`  ${r.id}: ${r.reason}`);
    lines.push('');
  }
  lines.push(`Total: ${formatBytes(p.totalBytes)} in ${p.steps.length} item(s)`);
  return lines.join('\n');
}
