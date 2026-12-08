# cleanyourai

`cya` lists and safely cleans the leftovers of AI coding agents on Linux: stale git worktrees, session folders, temporary files and caches. Every item gets a verdict, and nothing is removed without a preview and a typed confirmation.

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
cya clean <id>           # preview, then typed confirmation
cya clean --all-safe     # every item judged safe, still previewed
cya clean --dry-run      # show the preview and stop
cya restore <id>         # bring back a cleaned item
cya purge <id>           # permanently delete quarantined items
cya purge --archives     # permanently delete session archives
cya add ~/some/folder    # scan one more folder of yours
cya list-sources         # folders added with `add`
cya remove <path>        # stop scanning an added folder
cya skip <id>            # hide an item until it grows or the skip period ends
```

## Verdicts

- `safe`: for a worktree, nothing of value found (pushed, clean, idle, not in use). For Claude session folders, working directory gone and not in use. For other items, idle and not in use.
- `check`: something could not be verified or needs your judgment; each item is confirmed one by one.
- `keep`: never cleaned.

## Safety

- Nothing is deleted without a preview and a confirmation typed on an interactive terminal. There is no `--yes` option; with a non-interactive stdin, `cya` refuses and exits with code 2.
- A `keep` item can never be cleaned.
- A git branch is deleted only when its commit is on a remote. A rescue branch (`cya/rescue/...`) is created only when no branch contains the commit.
- If an item changes between the preview and the confirmation, the action is cancelled for that item.
- Files and plain folders, worktrees whose main repo is gone, and main clones go to a quarantine for 7 days and can be restored whole with `cya restore` during that time.
- Linked worktrees are removed with `git worktree remove`. `cya restore` recreates them from the journal when the commit is on a remote or on a `cya/rescue/` branch. Hand-made ignored files such as `.env` cannot come back; the preview says so.
- Claude session folders are archived. An archive lasts 90 days unless you purge it earlier with `cya purge --archives`; an archive pinned because it holds Claude memory with nowhere to merge never expires.
- Every `cya` command, except `--dry-run` runs and `cya restore`, first deletes the quarantine entries and archives that have expired.
- A plain folder that holds a git working tree, or sits inside one, is never judged on its age alone: it needs your confirmation, and it is kept when anything inside it is kept. Locked worktrees are kept. A worktree that git cannot inspect is refused, never quarantined.
- Agent memory is merged or kept pinned, never dropped. Settings, `CLAUDE.md`, skills, commands, agents, plugins and credentials are always protected.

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
