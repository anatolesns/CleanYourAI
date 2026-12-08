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

export async function loadSettings(paths: Paths): Promise<Settings> {
  let text: string;
  try {
    text = await readFile(paths.configFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_SETTINGS };
    throw err;
  }
  let raw: Record<string, unknown>;
  try {
    raw = parse(text);
  } catch (err) {
    throw new Error(`Invalid config ${paths.configFile}: ${(err as Error).message}`, {
      cause: err,
    });
  }
  const result: Settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (!(key in raw)) continue;
    const value = raw[key];
    const list = key === 'sources' || key === 'rebuildable';
    if (list ? !isStringList(value) : !isDays(value)) {
      const expected = list ? 'a list of strings' : 'a non-negative number';
      throw new Error(`Invalid config ${paths.configFile}: "${key}" must be ${expected}`);
    }
    Object.assign(result, { [key]: value });
  }
  return result;
}

export async function saveSettings(paths: Paths, settings: Settings): Promise<void> {
  await mkdir(dirname(paths.configFile), { recursive: true });
  await writeFile(paths.configFile, stringify(settings) + '\n');
}
