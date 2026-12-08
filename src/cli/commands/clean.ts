import type { Command } from 'commander';
import { executeClean, planClean } from '../../actions/clean/index.js';
import { signalExitCode } from '../../core/interrupt.js';
import { formatBytes, renderPlan } from '../../output/text.js';
import { createPrompter } from '../../prompt.js';
import { NO_TTY, type Cli } from '../context.js';

export function registerClean(program: Command, cli: Cli): void {
  const { io, out, err, json, begin, interrupt } = cli;

  program
    .command('clean')
    .argument('[id...]')
    .description('Preview, confirm and clean items')
    .option('--all-safe', 'clean every item judged safe')
    .option('--ignore-age', 'clean the listed items even if used too recently')
    .option('--keep-files', 'keep hand-made ignored files of the listed worktrees in quarantine')
    .option('--dry-run', 'show the preview and stop')
    .option('--offline', 'do not fetch or query forges')
    .option('--json', 'print the plan as JSON (with --dry-run)')
    .action(
      async (
        ids: string[],
        o: {
          allSafe?: boolean;
          ignoreAge?: boolean;
          keepFiles?: boolean;
          dryRun?: boolean;
          offline?: boolean;
          json?: boolean;
        },
      ) => {
        const dry = o.dryRun === true;
        if (!dry && !io.isTTY) {
          err(NO_TTY);
          cli.code = 2;
          return;
        }
        if (o.allSafe !== true && ids.length === 0) throw new Error('give item ids or --all-safe');
        if (o.ignoreAge === true && o.allSafe === true)
          throw new Error('--ignore-age needs item ids, not --all-safe');
        if (o.keepFiles === true && o.allSafe === true)
          throw new Error('--keep-files needs item ids, not --all-safe');
        if (o.json === true && !dry) throw new Error('--json needs --dry-run');
        const ctx = await begin(dry);
        const plan = await planClean(ctx, o.allSafe === true ? 'all-safe' : ids, {
          offline: o.offline === true,
          options: Object.fromEntries(
            ids.map((id) => [
              id,
              { ignoreAge: o.ignoreAge === true, keepFiles: o.keepFiles === true },
            ]),
          ),
        });
        if (o.json === true) json(plan);
        else out(renderPlan(plan, ctx.now(), ctx.settings.quarantineDays));
        if (plan.steps.length === 0) {
          cli.code = plan.refused.length > 0 ? 1 : 0;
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
          if (interrupt.requested()) cli.code = signalExitCode(interrupt.stoppedBy() ?? 'SIGINT');
          else if (res.aborted.length > 0) cli.code = 1;
        } finally {
          prompter.close();
        }
      },
    );
}
