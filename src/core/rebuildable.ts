import { DEFAULT_SETTINGS, loadSettings, saveSettings } from './config.js';
import type { Paths, Settings } from './types.js';

const PRECIOUS = [
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.claude',
  'memory',
  '.npmrc',
  '.netrc',
  '.kube',
  '.docker',
  '.pypirc',
];
const GENERIC = ['src', 'lib', 'docs', 'data', 'notes', 'config', 'app', 'packages'];

export function validateRebuildable(pattern: string): string | null {
  const bad = (reason: string): string => `'${pattern}': ${reason}`;
  if (pattern.trim() === '') return bad('pattern is empty');
  if (pattern !== pattern.trim()) return bad('must not have leading or trailing whitespace');
  if ([...pattern].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    return bad('must not contain control characters');
  }
  if (/[*?[\]{}]/.test(pattern))
    return bad('must not contain glob characters (matching is literal)');
  const segments = pattern.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return bad('must not have empty, . or .. segments or start or end with /');
  }
  if (segments.some((seg) => seg.toLowerCase().startsWith('.env'))) {
    return bad('must not contain a segment starting with .env');
  }
  if (
    segments.some(
      (seg) =>
        PRECIOUS.includes(seg.toLowerCase()) ||
        /secret|credential|private|\.pem$|\.key$|id_(rsa|ed25519|ecdsa)|\.(p12|pfx|keystore|jks)$/i.test(
          seg,
        ),
    )
  ) {
    return bad('must not contain a segment that may hold secrets or agent data');
  }
  return null;
}

export function rebuildableWarning(pattern: string): string | null {
  if (!pattern.split('/').some((seg) => GENERIC.includes(seg))) return null;
  return `warning: '${pattern}' will be treated as rebuildable in every repository`;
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
