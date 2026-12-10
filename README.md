# CleanYourAI

`cya` finds what AI coding agents leave on your disk (stale git worktrees, old session folders, temp files, caches) and cleans it safely. Every item gets a verdict, and nothing is removed without a preview and your confirmation.

![The cya terminal interface: leftovers grouped by risk, with the pink mascot](assets/screenshot.png)

## Install

Requires Linux, Node.js 20+ and git 2.17+. `gh` or `glab` are optional: with them, `cya` also checks whether a branch's pull or merge request was merged.

```sh
git clone https://github.com/anatolesns/CleanYourAI.git
cd CleanYourAI
npm ci && npm run build && npm link
```

## Use

Run `cya` in a terminal. Use the arrows to move, Space to select, Enter to act and Esc to quit. Items are grouped by risk:

| Group                     | Meaning                                                                     |
| ------------------------- | --------------------------------------------------------------------------- |
| Safe to delete            | Pushed, clean, unused: nothing of value is lost                             |
| Used recently             | Will be safe once unused for 7 days (worktrees) or 30 days (other items)    |
| Check before deleting     | You can settle it: unknown merge request state, hand-made files, recent use |
| Risky: work could be lost | For example a commit on no remote; selected one by one only                 |
| Keep: still needed        | Uncommitted changes, open merge request, in use: never cleaned              |

Prefer commands? These do the same:

```sh
cya scan              # list items with a verdict (--json, --offline)
cya show <id>         # why an item got its verdict
cya clean <id>        # preview, then confirm (--all-safe, --dry-run)
cya restore <id>      # bring back a cleaned item
cya add <folder>      # also scan a folder where your tools leave things
```

See `cya --help` for every command and option.

## Safety

- A preview and a confirmation come before every deletion; with no terminal, `cya` refuses.
- Each item is checked again just before it is cleaned.
- Files and folders go to a quarantine for 7 days. Claude session folders are archived for 90 days. Both can be restored.
- Unpushed commits are kept on a `cya/rescue/...` branch. Agent memory is merged or kept, never dropped.
- Settings, `CLAUDE.md`, skills, plugins and credentials are never touched.

Config lives in `~/.config/cleanyourai/`, and data (quarantine, archives, journal) in `~/.local/share/cleanyourai/`.

## Find more leftovers with Claude Code

The `find-agent-leftovers` skill looks, read-only, for agent folders `cya` does not scan yet, and proposes `cya add` for each. To install it:

```sh
cp -r skills/find-agent-leftovers ~/.claude/skills/
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). License: MIT.
