---
name: find-agent-leftovers
description: Use when the user asks to find what AI coding agents left behind, says their disk is filling up, or says "find agent leftovers", "trouve ce que les agents ont laissé", "mon disque se remplit". Finds leftover agent folders that the cya CLI does not scan yet and proposes adding them.
---

# Find agent leftovers

Find folders left by AI coding agents (worktrees, caches, session data) that `cya` does not know about, then propose adding them. Exploration is read-only.

## Rules

- Never delete or move anything. Never run `cya clean`, `cya purge` or `cya restore`.
- Run `cya add <path>` only after the user explicitly agrees for that exact path.
- Use `cya ... --json` and plain read-only commands (`du`, `stat`, `git`, `find`, `ls`). Never `rm`, `mv`, `git worktree remove` or `git branch -d`.
- `ls` and `find` may be aliased: prefix them with `command`.

## Steps

1. Get what is already covered:
   - `cya scan --json --offline` (items have `path`, `sizeBytes`, `verdict`, `group` and `blockers` with their `remedies`; also `archives`, `lastFetch`)
   - `cya list-sources`
2. Explore, read-only. Skip anything already covered in step 1 and anything under `~/.claude` (Claude Code's own config and data: cya scans its leftovers and protects the rest):
   - Hidden folders of `$HOME`, recent and large: `du -sh -- ~/.[!.]* 2>/dev/null | sort -rh | head -20`, then `stat` the suspects for their last modification.
   - Worktrees outside known repos: folders whose `.git` is a file (`gitdir: ...`). Check with `git -C <dir> status --short` and `git -C <dir> log -1 --format=%cr`.
   - Working directories of recent transcripts: the `cwd` of `~/.claude/projects/*/*.jsonl` files modified in the last 30 days; list those that do not exist or sit outside known repos.
   - Entries of `/tmp` that grow: `du -sh /tmp/* 2>/dev/null | sort -rh | head`.
3. For each suspect give: path, size, reason, and the proposed command `cya add <path>`.
4. Ask which paths the user accepts. Run `cya add` only for those, then `cya scan` to show the result.
