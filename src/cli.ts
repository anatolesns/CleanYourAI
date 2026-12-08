#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Command, CommanderError } from 'commander';
import { executeClean, planClean } from './actions/clean.js';
import { journalPurge, purgeExpired } from './actions/purge.js';
import { restore } from './actions/restore.js';
import { loadSettings, saveSettings } from './core/config.js';
import { run } from './core/exec.js';
import { processInterrupt, type Interrupt } from './core/interrupt.js';
import { resolvePaths } from './core/paths.js';
import type { Ctx, Runner } from './core/types.js';
import { isProtected } from './detect/others.js';
import { formatBytes, renderItem, renderPlan, renderScan } from './output/text.js';
import { createPrompter } from './prompt.js';
import { scan, scanOne } from './scan.js';
import { hasArchive, listArchives, purgeArchives } from './state/archive.js';
import { latestFor } from './state/journal.js';
import { listQuarantine, purgeQuarantine } from './state/quarantine.js';
import { addSkip } from './state/skips.js';

export interface Io {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
  uid?: number;
  now?: () => Date;
  run?: Runner;
  interrupt?: Interrupt;
}

const NO_TTY = 'cya: this command deletes data and needs an interactive terminal to confirm';

export async function main(argv: string[], io: Io): Promise<number> {
  const out = (text: string): void => void io.stdout.write(`${text}\n`);
  const err = (text: string): void => void io.stderr.write(`${text}\n`);
  let code = 0;
  const interrupt = io.interrupt ?? processInterrupt;

  async function begin(skipPurge: boolean): Promise<Ctx> {
    const paths = resolvePaths(io.env, io.uid ?? 0);
    const ctx: Ctx = {
      paths,
      settings: await loadSettings(paths),
      now: io.now ?? (() => new Date()),
      run: io.run ?? run,
    };
    if (!skipPurge) for (const w of await purgeExpired(ctx)) err(`cya: warning: ${w}`);
    return ctx;
  }

  const json = (value: unknown): void => out(JSON.stringify(value, null, 2));

  const program = new Command('cya')
    .description('List and safely clean leftovers from AI coding agents')
    .version(createRequire(import.meta.url)('../package.json').version)
    .exitOverride()
    .configureOutput({
      writeOut: (s) => void io.stdout.write(s),
      writeErr: (s) => void io.stderr.write(s),
    });

  program
    .command('scan')
    .description('List leftovers with a verdict (safe, check, keep)')
    .option('--json', 'print JSON only')
    .option('--offline', 'do not fetch or query forges')
    .option('--all', 'include skipped items')
    .action(async (o: { json?: boolean; offline?: boolean; all?: boolean }) => {
      const ctx = await begin(false);
      const result = await scan(ctx, {
        offline: o.offline === true,
        includeSkipped: o.all === true,
      });
      if (o.json === true) json(result);
      else out(renderScan(result, { offline: o.offline === true }));
    });

  program
    .command('show')
    .argument('<id>')
    .description('Show one item with its evidence')
    .option('--json', 'print JSON only')
    .option('--offline', 'do not query forges')
    .action(async (id: string, o: { json?: boolean; offline?: boolean }) => {
      const ctx = await begin(false);
      const item = await scanOne(ctx, id, { offline: o.offline === true });
      if (item === null) {
        err(`cya: no item ${id}`);
        code = 1;
      } else if (o.json === true) json(item);
      else out(renderItem(item, ctx.now()));
    });

  program
    .command('clean')
    .argument('[id...]')
    .description('Preview, confirm and clean items')
    .option('--all-safe', 'clean every item judged safe')
    .option('--dry-run', 'show the preview and stop')
    .option('--offline', 'do not fetch or query forges')
    .option('--json', 'print the plan as JSON (with --dry-run)')
    .action(
      async (
        ids: string[],
        o: { allSafe?: boolean; dryRun?: boolean; offline?: boolean; json?: boolean },
      ) => {
        const dry = o.dryRun === true;
        if (!dry && !io.isTTY) {
          err(NO_TTY);
          code = 2;
          return;
        }
        if (o.allSafe !== true && ids.length === 0) throw new Error('give item ids or --all-safe');
        if (o.json === true && !dry) throw new Error('--json needs --dry-run');
        const ctx = await begin(dry);
        const plan = await planClean(ctx, o.allSafe === true ? 'all-safe' : ids, {
          offline: o.offline === true,
        });
        if (o.json === true) json(plan);
        else out(renderPlan(plan));
        if (plan.steps.length === 0) {
          code = plan.refused.length > 0 ? 1 : 0;
          return;
        }
        if (dry) return;
        const prompter = createPrompter(io.stdin, io.stdout, interrupt);
        try {
          if (!(await prompter.confirm('Proceed? [y/N] '))) {
            out('Nothing was changed.');
            return;
          }
          const res = await executeClean(
            ctx,
            plan,
            (s) => prompter.confirm(`Delete ${s.item.path} anyway? [y/N] `),
            interrupt,
          );
          out(
            `Done: ${res.done.length} item(s), freed ${formatBytes(res.freedBytes)}, moved to quarantine ${formatBytes(res.quarantinedBytes)}`,
          );
          for (const a of res.aborted) out(`Aborted ${a.id}: ${a.reason}`);
          for (const w of res.warnings) out(`Warning ${w.id}: ${w.reason}`);
          if (interrupt.requested()) code = 130;
          else if (res.aborted.length > 0) code = 1;
        } finally {
          prompter.close();
        }
      },
    );

  program
    .command('restore')
    .argument('<id>')
    .description('Restore a cleaned item from quarantine, archive or the journal')
    .option('--dry-run', 'only check that something can be restored')
    .action(async (id: string, o: { dryRun?: boolean }) => {
      // No startup purge: it could delete the very item asked for
      const ctx = await begin(true);
      if (o.dryRun === true) {
        const known =
          (await listQuarantine(ctx.paths)).some((q) => q.id === id) ||
          (await hasArchive(ctx.paths, id)) ||
          (await latestFor(ctx.paths, id)) !== null;
        if (!known) throw new Error(`Nothing to restore for ${id}`);
        out(`Would restore ${id}`);
        return;
      }
      out(await restore(ctx, id));
    });

  program
    .command('purge')
    .argument('[id...]')
    .description('Permanently delete quarantined items (or archives with --archives)')
    .option('--archives', 'purge session archives instead of the quarantine')
    .option('--dry-run', 'show what would be deleted')
    .action(async (ids: string[], o: { archives?: boolean; dryRun?: boolean }) => {
      const dry = o.dryRun === true;
      if (!dry && !io.isTTY) {
        err(NO_TTY);
        code = 2;
        return;
      }
      const ctx = await begin(dry);
      const only = ids.length > 0 ? ids : undefined;
      const store = o.archives === true ? 'archives' : 'quarantine';
      const listed =
        store === 'archives'
          ? (await listArchives(ctx.paths)).map((a) => ({
              id: a.id,
              sizeBytes: a.sizeBytes,
              where: a.originalDirs.join(', '),
              expiresAt: a.expiresAt,
              pinned: a.pinnedMemory,
            }))
          : (await listQuarantine(ctx.paths)).map((q) => ({
              id: q.id,
              sizeBytes: q.sizeBytes,
              where: q.originalPath,
              expiresAt: q.expiresAt,
              pinned: false,
            }));
      const found = listed.filter((e) => !only || only.includes(e.id));
      for (const e of found) {
        out(
          `${e.id}  ${formatBytes(e.sizeBytes)}  ${e.where}  expires ${e.expiresAt.slice(0, 10)}${e.pinned ? '  kept (contains Claude memory)' : ''}`,
        );
      }
      for (const id of (only ?? []).filter((id) => !listed.some((e) => e.id === id))) {
        out(`${id}: unknown, nothing to purge`);
      }
      const deletable = found.filter((e) => !e.pinned).length;
      out(`${deletable} ${store} entr${deletable === 1 ? 'y' : 'ies'} to delete`);
      if (deletable === 0) return;
      if (dry) return;
      const prompter = createPrompter(io.stdin, io.stdout, interrupt);
      try {
        if (!(await prompter.confirm(`Delete these ${store} permanently? [y/N] `))) {
          out('Nothing was changed.');
          return;
        }
      } finally {
        prompter.close();
      }
      const freed =
        store === 'archives'
          ? await purgeArchives(ctx, {
              onlyExpired: false,
              ...(only && { ids: only }),
              onPinned: (id) => out(`kept ${id}: contains Claude memory with nowhere to merge`),
            })
          : await purgeQuarantine(ctx.paths, ctx.now(), {
              onlyExpired: false,
              ...(only && { ids: only }),
            });
      try {
        await journalPurge(ctx, store, freed, only);
      } catch (e) {
        err(
          `cya: warning: could not write the journal: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      out(`Freed ${formatBytes(freed)}`);
    });

  program
    .command('add')
    .argument('<path>')
    .description('Add a folder of yours to the scanned sources')
    .action(async (path: string) => {
      const ctx = await begin(false);
      const abs = resolve(path);
      if (isProtected(ctx.paths, abs)) throw new Error(`${abs} is protected`);
      if ((await stat(abs).catch(() => null)) === null) throw new Error(`${abs} does not exist`);
      if (!ctx.settings.sources.includes(abs)) {
        await saveSettings(ctx.paths, { ...ctx.settings, sources: [...ctx.settings.sources, abs] });
      }
      out(`Added ${abs}`);
    });

  program
    .command('remove')
    .argument('<path>')
    .description('Remove a folder from the scanned sources')
    .action(async (path: string) => {
      const ctx = await begin(false);
      const abs = resolve(path);
      if (!ctx.settings.sources.includes(abs)) throw new Error(`${abs} is not a source`);
      await saveSettings(ctx.paths, {
        ...ctx.settings,
        sources: ctx.settings.sources.filter((s) => s !== abs),
      });
      out(`Removed ${abs}`);
    });

  program
    .command('list-sources')
    .description('List the folders added with `add`')
    .action(async () => {
      const ctx = await begin(false);
      for (const s of ctx.settings.sources) out(s);
    });

  program
    .command('skip')
    .argument('<id>')
    .description('Hide an item until it grows or the skip period ends')
    .action(async (id: string) => {
      const ctx = await begin(false);
      const item = await scanOne(ctx, id, { offline: true });
      if (item === null) throw new Error(`no item ${id}`);
      await addSkip(ctx.paths, item, ctx.now());
      out(`Skipped ${id}`);
    });

  try {
    await program.parseAsync(argv, { from: 'user' });
    return code;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode;
    err(`cya: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => processInterrupt.onSignal(signal));
  }
  process.exitCode = await main(process.argv.slice(2), {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    isTTY: process.stdin.isTTY === true,
    env: process.env,
    uid: process.getuid?.() ?? 0,
  });
}
