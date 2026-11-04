#!/usr/bin/env bash
# Auto backup: commits anything left uncommitted and pushes it to GitHub.
# Run by the Stop hook in .claude/settings.json after every Claude turn. It never fails the session:
# offline, no remote, a merge in progress or a suspicious file just means "skip this time"
# (the reason goes to .git/autobackup.log). Real commits made by Claude are pushed as they are;
# leftovers become "Auto backup <time>" commits.
cd "$(dirname "$0")/.." || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
LOG="$(git rev-parse --git-dir)/autobackup.log"
say() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG"; }

# Never in the middle of a merge, rebase or cherry-pick.
for f in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply; do
    [ -e "$(git rev-parse --git-path "$f")" ] && { say "skipped: $f in progress"; exit 0; }
done

git add -A >/dev/null 2>&1

if ! git diff --cached --quiet; then
    # Guard: key-like strings in what is about to be saved, or files too big for GitHub (100 MB).
    if git diff --cached -U0 | grep -E '^\+' | grep -qE 'sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----'; then
        git reset -q; say "skipped: something that looks like a secret is in the changes (nothing saved)"; exit 0
    fi
    big=$(git diff --cached --name-only -z | xargs -0 -I{} sh -c 'f="{}"; [ -f "$f" ] && [ "$(wc -c < "$f")" -gt 50000000 ] && echo "$f"' | head -1)
    if [ -n "$big" ]; then git reset -q; say "skipped: $big is over 50 MB (nothing saved)"; exit 0; fi
    git commit -q -m "Auto backup $(date '+%Y-%m-%d %H:%M')" >/dev/null 2>&1 && say "committed"
fi

# Push when there is a remote and something to send.
if git remote get-url origin >/dev/null 2>&1; then
    if [ -n "$(git log '@{u}..HEAD' --oneline 2>/dev/null)" ] || ! git rev-parse '@{u}' >/dev/null 2>&1; then
        if timeout 60 git push -q -u origin HEAD >/dev/null 2>&1; then say "pushed"; else say "push failed (offline?), will try next time"; fi
    fi
fi
exit 0
