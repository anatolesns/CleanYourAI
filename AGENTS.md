# AGENTS.md

`cya` (CleanYourAI) lists and safely cleans AI-agent leftovers on Linux. TypeScript ESM, Node 20+, Ink terminal UI. Commands are in `package.json`; contributor rules are in `CONTRIBUTING.md`.

## Done means

`npm run lint && npm run typecheck && npm test` all pass, with tests for every logic change. A change to what the interface displays also comes with a screenshot of the new screen (before and after when something changed), for the pull request.

## Layout

- `src/scan`, `src/detect`, `src/verdict`: find items and decide `safe` / `check` / `keep`, their group and blockers.
- `src/actions`: clean, restore, purge, keep-files, memory merge.
- `src/state`: quarantine, archives, journal, skips on disk.
- `src/ui`: Ink interface. Pure state in `src/ui/state`, hooks in `src/ui/hooks`, one component per file in `src/ui/components`. The UI renders decisions made in core.

## Invariants

- Every removal goes through a preview, a confirmation, a re-check right before the step, then a journal entry. Keep the existing step order in `src/actions/clean`.
- Tests run in a temporary home from `test/helpers/fixtures.ts` (`makeHome`, `makeRepo`). Run real-disk commands only read-only (`scan`, `show`, the UI then Esc).
- Test data uses made-up names (`/home/me`, `feat-1`, `my-app`).
- Relative imports end in `.js` (Node ESM).
- Ink stays on 6.x: later majors need Node 22.

## Gotchas

- Git calls run with `LC_ALL=C` and `GIT_OPTIONAL_LOCKS=0` through `src/core/exec.ts`, which also kills process groups on timeout and on interrupt.
- A closed terminal (SIGHUP) must let the current step finish: stream errors are ignored (`src/core/streams.ts`) and the process ends by the signal (`exitProcess`), because Node 22 aborts when it resets a terminal that hung up.
- The UI must fit 80x16. Width math uses `string-width`, never `.length`.
