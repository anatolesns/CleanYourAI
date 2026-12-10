# Contributing

Thanks for helping. Bug reports, new leftover sources and fixes are all welcome.

## Report a bug or a missed leftover

Open an issue with:

- what `cya` did, and what you expected;
- the output of `cya show <id>` for the item, if there is one;
- for a leftover `cya` does not find: which tool created it and where it lives.

Replace your own paths and project names before you paste output.

## Set up

```sh
npm ci
npm run build
node dist/cli.js          # the interface, on your real disk: browse, then Esc
node dist/cli.js scan --offline
```

`cya` only reads until you confirm a clean. To try a clean, use a throwaway home: `HOME=/tmp/cya-try TMPDIR=/tmp/cya-try/tmp node dist/cli.js`.

## Before opening a pull request

```sh
npm run lint && npm run typecheck && npm test
```

All three must pass. Then:

- **Add tests** for any logic you change. Tests that touch the filesystem use `makeHome()` and `makeRepo()` from `test/helpers/fixtures.ts`, so they run in a temporary home. A test must never clean, purge or restore anything in a real home folder.
- **Use made-up names** in test data and examples (`/home/me`, `my-app`, `feat-1`), never real paths or project names.
- **Show the interface.** Any change to what the interface displays comes with a screenshot of the new screen in the pull request (before and after when something changed).
- **Keep one subject per pull request.** A refactor goes in its own pull request, separate from fixes.
- **Write commit messages** as `type(scope): emoji description`, for example `fix: 🐛 keep the journal when the terminal closes`.

## Safety rules

`cya` deletes things, so a change that can remove data must keep these guarantees:

- a preview and an explicit confirmation before anything is removed;
- each step checked again right before it runs, and written to the journal right after;
- a way back: quarantine, archive, or a `cya/rescue/` branch;
- protected files (settings, `CLAUDE.md`, skills, credentials, agent memory) never removed.

Explain in the pull request how your change keeps them.

## Code style

- TypeScript, strict, with no type assertions (`as`) when a type can be expressed instead.
- One React component per file, named in PascalCase. The interface (`src/ui`) only displays: verdicts and groups are decided in `src/verdict` and `src/scan`.
- Comments in English, short, and only when the code cannot say it.
