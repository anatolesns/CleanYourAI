import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_CONCURRENT = 32;

export async function diskUsage(path: string): Promise<{ bytes: number; partial: boolean }> {
  let active = 0;
  const waiting: (() => void)[] = [];
  async function limited<T>(task: () => Promise<T>): Promise<T> {
    if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  }

  let bytes = 0;
  let partial = false;

  async function visit(p: string): Promise<void> {
    let isDir: boolean;
    try {
      const st = await limited(() => lstat(p));
      bytes += st.blocks * 512;
      isDir = st.isDirectory();
    } catch {
      partial = true;
      return;
    }
    if (!isDir) return;
    let names: string[];
    try {
      names = await limited(() => readdir(p));
    } catch {
      partial = true;
      return;
    }
    await Promise.all(names.map((name) => visit(join(p, name))));
  }

  await visit(path);
  return { bytes, partial };
}
