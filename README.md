# cleanyourai

`cya` lists and safely cleans the leftovers of AI coding agents on Linux: stale git worktrees, session folders, temporary files and caches. Every item gets a verdict, and nothing is removed without a preview and a confirmation.

![The cya terminal interface: groups of leftovers by risk, with the pink mascot](assets/screenshot.png)

## Install

```sh
npm i -g cleanyourai
```

The command is `cya`.

Requirements: Linux, Node.js >= 20, git 2.17 or later. `gh` and `glab` are optional; when present they are used to check whether a branch has a merged pull or merge request.

## Usage

```sh
cya scan                 # list items with a verdict
cya scan --json          # same, as JSON (schemaVersion 1)
cya scan --offline       # do not fetch or query forges
cya scan --all           # include skipped items
cya show <id>            # one item with its evidence
cya clean <id>           # preview, then confirmation (y/yes)
cya clean --all-safe     # every item judged safe, still previewed
cya clean --dry-run      # show the preview and stop
cya clean <id> --ignore-age   # clean even if used too recently (that item, that run)
cya clean <id> --keep-files   # keep hand-made ignored files in quarantine first
cya ui                   # full-screen interface (same as `cya` on a terminal)
cya restore <id>         # bring back a cleaned item
cya purge <id>           # permanently delete quarantined items
cya purge --archives     # permanently delete session archives
cya add ~/some/folder    # scan one more folder of yours
cya list-sources         # folders added with `add`
cya remove <path>        # stop scanning an added folder
cya skip <id>            # hide an item until it grows or the skip period ends
cya rebuildable add <p>  # treat a folder name as regenerated (also: remove, list)
```

`cya show <id>` also prints the push command for a commit that is on no remote, and the name and PID of the processes using the item. The push command is only displayed, never run.

## Interactive mode

Run `cya` with no arguments on a terminal, or `cya ui`. Without a terminal, `cya` with no arguments prints the help. The interface needs at least 80x16; below that it asks you to enlarge the terminal and comes back when it fits.

Keys: up/down move, left/right fold and unfold a group (and switch between buttons), Space selects, Enter opens an item's actions or runs/confirms, Esc goes back or quits. Ctrl-C acts like Esc, except during a clean.

Items are put in groups:

- Safe to delete: verdict `safe`.
- Used recently: safe to delete later: `check` where the only open point is that the item was used too recently. Each item says when it was last used and in how many days it becomes safe (cya waits 7 d after the last use of a worktree, 30 d for other items).
- Check before deleting: `check` where every open point can be settled by you: used too recently, hand-made ignored files, merge request state unknown, or git trees to review.
- Risky: work could be lost: any other `check`: a commit on no remote, an origin repository that is gone or cannot be inspected, an unknown last use, an unknown working directory, or any other failed check not listed above. Selected one by one only.
- Keep: still needed: verdict `keep` (for example uncommitted changes, a stash, a lock, an open merge request, or a process using it), never selectable.

An item moves between groups when its facts change: time passes, you check online, you keep its hand-made files, or you mark a folder as rebuildable. Items under 1 MB are collapsed into one line per group. Skipped items are hidden behind a "Show N skipped items" line. Group selection is available for Safe to delete and Used recently only.

Enter on an item opens its action menu. Entries depend on what blocks the item:

- Keep these files and select: copy the hand-made ignored files to quarantine before the worktree is removed (same as `--keep-files`).
- Delete anyway and select: ignore the idle age for that item and that clean (same as `--ignore-age`).
- Check online: fetch the item's repository and query the forge for the merge request state (`cya show <id>` does the same unless `--offline`).
- Mark `<folder>` as rebuildable: add a folder name to the rebuildable patterns.
- Show push command: displayed, never run.
- Show processes: the name and PID of what uses the item.

Cleaning: the preview opens on Cancel; you must press right, then Enter, to delete. Each item that needs a confirmation asks it with No as the default. Esc or Ctrl-C during a clean lets the current step finish and stops before the next one, then shows what remains; a second one forces the stop and exits with code 130. A SIGINT, SIGTERM or SIGHUP sent to the process does the same for the current step, then `cya` exits with code 130, 143 or 129. In the CLI, an interrupted `cya clean` finishes the current item, prints its summary and exits with code 130 (143 for SIGTERM, 129 for SIGHUP).

## Blockers and remedies

- `--ignore-age` only tolerates a known age that is under the threshold, never an unknown last use. It applies to the listed items and that run only. It cannot be combined with `--all-safe`.
- `--keep-files` copies the hand-made ignored files of the listed worktrees to quarantine (7 days) before the worktree is removed; if the copy fails, the worktree is not removed. The preview shows the size kept. `cya restore <id>-files` puts them back and never overwrites a file that exists. It cannot be combined with `--all-safe`.
- `cya rebuildable add <pattern>` takes a folder name or a run of folders (`a/b`) matched literally. It refuses an empty pattern, glob characters, empty, `.` or `..` segments (so no leading or trailing `/`), segments starting with `.env`, and names that may hold secrets or agent data (`.git`, `.ssh`, names with `secret`, `credential`, `private`, `.pem`, `.key`...). Generic names such as `src`, `lib`, `docs` or `data` are accepted with a warning that they apply in every repository. `cya rebuildable list` shows each pattern as `default` or `user`.

## Verdicts

- `safe`: for a worktree, nothing of value found (pushed, clean, idle, not in use). For Claude session folders, working directory gone and not in use. For other items, idle and not in use.
- `check`: something could not be verified or needs your judgment; each item is confirmed one by one.
- `keep`: never cleaned.

## Safety

- Nothing is deleted without a preview and a confirmation: `y` or `yes` typed in the CLI, or the buttons in the interface (the preview opens on Cancel and each per-item confirmation defaults to No). It needs an interactive terminal. There is no `--yes` option; with a non-interactive stdin, `cya` refuses and exits with code 2.
- A `keep` item can never be cleaned.
- A git branch is deleted only when its commit is on a remote. A rescue branch (`cya/rescue/...`) is created only when no branch contains the commit.
- If an item changes between the preview and the confirmation, the action is cancelled for that item.
- Files and plain folders, worktrees whose main repo is gone, and main clones go to a quarantine for 7 days and can be restored whole with `cya restore` during that time.
- Linked worktrees are removed with `git worktree remove`. `cya restore` recreates them from the journal when the commit is on a remote or on a `cya/rescue/` branch. Hand-made ignored files such as `.env` cannot come back, unless you keep them with `--keep-files` (Keep these files in the interface); the preview says so.
- Claude session folders are archived. An archive lasts 90 days unless you purge it earlier with `cya purge --archives`; an archive pinned because it holds Claude memory with nowhere to merge never expires.
- Every `cya` command, except `--dry-run` runs and `cya restore`, first deletes the quarantine entries and archives that have expired.
- A plain folder that holds a git working tree, or sits inside one, is never judged on its age alone: it needs your confirmation, and it is kept when anything inside it is kept. Locked worktrees are kept. A worktree that git cannot inspect is refused, never quarantined.
- Agent memory is merged or kept pinned, never dropped. Settings, `CLAUDE.md`, skills, commands, agents, plugins and credentials are always protected.

## JSON

`--json` output keeps `"schemaVersion": 1`. Each item has two added fields: `group` (`now`, `soon`, `decide`, `risk` or `keep`) and `blockers`, a list of `{ check, status, text, remedies, entries?, daysLeft? }` for each check that is not ok. `remedies` lists what can settle it: `check-online`, `ignore-age`, `keep-files`, `mark-rebuildable`, `show-push`, `show-process`.

## Files

- Config: `$XDG_CONFIG_HOME/cleanyourai/config.toml` (default `~/.config/cleanyourai/config.toml`)
- Data (quarantine, archives, journal, skips): `$XDG_DATA_HOME/cleanyourai/` (default `~/.local/share/cleanyourai/`)

## Skill for Claude Code

The `find-agent-leftovers` skill explores your machine read-only for agent folders that `cya` does not scan yet and proposes `cya add` for each, only after your agreement. Install it by copying it:

```sh
cp -r skills/find-agent-leftovers ~/.claude/skills/
```

## License

MIT
