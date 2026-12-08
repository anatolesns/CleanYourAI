import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parse, stringify } from 'smol-toml';
import type { Paths, Settings } from './types.js';

export const DEFAULT_SETTINGS: Settings = {
  sources: [],
  worktreeDays: 7,
  agedDays: 30,
  quarantineDays: 7,
  archiveDays: 90,
  skipDays: 30,
  rebuildable: [
    'node_modules',
    'dist',
    'build',
    'target',
    '.next',
    '.turbo',
    '.venv',
    'venv',
    '.pytest_cache',
    '.mypy_cache',
    '.ruff_cache',
    '.husky/_',
    '__pycache__',
    'coverage',
    '.cache',
  ],
};

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err;
}

export async function loadSettings(paths: Paths): Promise<Settings> {
  let text: string;
  try {
    text = await readFile(paths.configFile, 'utf8');
  } catch (err) {
    if (isErrnoException(err) && err.code === 'ENOENT') return structuredClone(DEFAULT_SETTINGS);
    throw err;
  }
  let raw: Record<string, unknown>;
  try {
    raw = parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid config ${paths.configFile}: ${reason}`, { cause: err });
  }
  const result = structuredClone(DEFAULT_SETTINGS);
  for (const key of ['sources', 'rebuildable'] as const) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (!isStringList(value)) {
      throw new Error(`Invalid config ${paths.configFile}: "${key}" must be a list of strings`);
    }
    result[key] = value;
  }
  for (const key of [
    'worktreeDays',
    'agedDays',
    'quarantineDays',
    'archiveDays',
    'skipDays',
  ] as const) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (!isDays(value)) {
      throw new Error(`Invalid config ${paths.configFile}: "${key}" must be a non-negative number`);
    }
    result[key] = value;
  }
  return result;
}

export async function saveSettings(paths: Paths, settings: Settings): Promise<void> {
  await mkdir(dirname(paths.configFile), { recursive: true });
  await writeFile(paths.configFile, stringify(settings) + '\n');
}
