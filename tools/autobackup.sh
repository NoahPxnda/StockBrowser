#!/usr/bin/env bash
# Auto backup. Code repo: pushes existing commits; leaves working files and the index untouched.
# paperwork/ (its own private repo): commits everything there and pushes.
# Shared by Codex and Claude Stop hooks. Failures are logged and never fail the session.
cd "$(dirname "$0")/.." || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
LOG="$(cd "$(git rev-parse --git-dir)" && pwd)/autobackup.log"
say() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG"; }

# Paperwork first, so a busy or offline code repo cannot skip it. Both timeouts plus the tests fit the 90 s hook limit.
if [ -e paperwork/.git ]; then
    (
        cd paperwork || exit 0
        for f in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply; do
            [ -e "$(git rev-parse --git-path "$f")" ] && { say "paperwork skipped: $f in progress"; exit 0; }
        done
        git add -A >/dev/null 2>&1 || { say "paperwork add failed"; exit 0; }
        git diff --cached --quiet || git commit -q -m "backup $(date '+%Y-%m-%d %H:%M')" >/dev/null 2>&1 || say "paperwork commit failed"
        git remote get-url origin >/dev/null 2>&1 || exit 0
        if [ -n "$(git log '@{u}..HEAD' --oneline 2>/dev/null)" ] || ! git rev-parse '@{u}' >/dev/null 2>&1; then
            if timeout 20 git push -q -u origin HEAD >/dev/null 2>&1; then say "paperwork pushed"; else say "paperwork push failed (offline?), will try next time"; fi
        fi
    )
fi

# The installed app follows its source: a change is built, tested and put into Resolve's menu in the background.
SHIP=paperwork/prototypes/native-rust/ship.cjs
[ -f "$SHIP" ] && { node "$SHIP" --later >/dev/null 2>&1 || say "ship could not start"; }

# Code repo. Never in the middle of a merge, rebase or cherry-pick.
for f in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply; do
    [ -e "$(git rev-parse --git-path "$f")" ] && { say "skipped: $f in progress"; exit 0; }
done

# Push when there is a remote and something to send.
if git remote get-url origin >/dev/null 2>&1; then
    if [ -n "$(git log '@{u}..HEAD' --oneline 2>/dev/null)" ] || ! git rev-parse '@{u}' >/dev/null 2>&1; then
        # A backup must not depend on a green working tree (it may hold unfinished edits): push first, record test state.
        if timeout 40 git push -q -u origin HEAD >/dev/null 2>&1; then say "pushed"; else say "push failed (offline?), will try next time"; fi
        # A run killed by the timeout cannot clean up after itself, so its temp files go in one folder removed here.
        T="$(mktemp -d)" || exit 0
        W="$(cygpath -w "$T" 2>/dev/null || printf %s "$T")"
        if TMPDIR="$T" TEMP="$W" TMP="$W" timeout 25 node --test "tests/*.test.js" >/dev/null 2>&1; then say "tests passing"; else say "tests failing or slow (working tree, not blocking)"; fi
        rm -rf "$T" 2>/dev/null || say "test temp not fully removed: $T"
    fi
fi
exit 0
