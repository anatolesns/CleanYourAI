import { DEFAULT_SETTINGS, loadSettings, saveSettings } from './config.js';
import type { Paths, Settings } from './types.js';

export function validateRebuildable(pattern: string): string | null {
  if (pattern.trim() === '') return 'pattern is empty';
  if ([...pattern].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    return 'pattern contains control characters';
  }
  if (pattern.startsWith('.env')) return 'patterns starting with .env are never rebuildable';
  if (pattern.startsWith('/') || pattern.endsWith('/')) {
    return 'pattern must not start or end with /';
  }
  if (pattern.split('/').includes('..')) return 'pattern must not contain ..';
  return null;
}

export function suggestRebuildable(entry: string): string | null {
  if (!entry.endsWith('/')) return null;
  const last = entry
    .split('/')
    .filter((s) => s !== '')
    .pop();
  if (last === undefined || validateRebuildable(last) !== null) return null;
  return last;
}

export async function addRebuildable(paths: Paths, pattern: string): Promise<Settings> {
  const error = validateRebuildable(pattern);
  if (error !== null) throw new Error(error);
  const settings = await loadSettings(paths);
  if (settings.rebuildable.includes(pattern)) return settings;
  const next = { ...settings, rebuildable: [...settings.rebuildable, pattern] };
  await saveSettings(paths, next);
  return next;
}

export async function removeRebuildable(paths: Paths, pattern: string): Promise<Settings> {
  const settings = await loadSettings(paths);
  if (!settings.rebuildable.includes(pattern))
    throw new Error(`${pattern} is not a rebuildable pattern`);
  const next = { ...settings, rebuildable: settings.rebuildable.filter((p) => p !== pattern) };
  await saveSettings(paths, next);
  return next;
}

export function isDefaultRebuildable(pattern: string): boolean {
  return DEFAULT_SETTINGS.rebuildable.includes(pattern);
}
