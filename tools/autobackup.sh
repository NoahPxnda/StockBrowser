#!/usr/bin/env bash
# Auto backup: pushes existing commits; leaves working files and the index untouched.
# Shared by Codex and Claude Stop hooks. Failures are logged and never fail the session.
cd "$(dirname "$0")/.." || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
LOG="$(git rev-parse --git-dir)/autobackup.log"
say() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG"; }

# Never in the middle of a merge, rebase or cherry-pick.
for f in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply; do
    [ -e "$(git rev-parse --git-path "$f")" ] && { say "skipped: $f in progress"; exit 0; }
done

# Push when there is a remote and something to send.
if git remote get-url origin >/dev/null 2>&1; then
    if [ -n "$(git log '@{u}..HEAD' --oneline 2>/dev/null)" ] || ! git rev-parse '@{u}' >/dev/null 2>&1; then
        if ! timeout 300 node --test "tests/*.test.js" >/dev/null 2>&1; then say "skipped push: tests failing"; exit 0; fi
        if timeout 60 git push -q -u origin HEAD >/dev/null 2>&1; then say "pushed"; else say "push failed (offline?), will try next time"; fi
    fi
fi
exit 0
