#!/usr/bin/env bash
# Keep byrmsh/paseo in step with upstream getpaseo/paseo.
#
#   main  <- mirror of upstream main
#   feat/* (listed in ./branches) <- rebased onto upstream main
#   fork  <- upstream main + each feature branch merged in order; what machines build
#
# Runs in a dedicated clone ($PASEO_FORK_CLONE) with remotes `origin` (upstream) and
# `byrmsh` (the fork). On a rebase or merge conflict nothing is pushed: byrmsh keeps the
# last good state, the conflict is written to $STATE_DIR/conflict, and the script exits 2.
set -euo pipefail

TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLONE="${PASEO_FORK_CLONE:-$HOME/Projects/paseo-fork}"
STATE_DIR="${PASEO_FORK_STATE:-$HOME/.local/state/paseo-fork}"
mkdir -p "$STATE_DIR"
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }

if [ ! -d "$CLONE/.git" ]; then
  git clone -q -o byrmsh https://github.com/byrmsh/paseo.git "$CLONE"
  git -C "$CLONE" remote add origin https://github.com/getpaseo/paseo.git
fi
cd "$CLONE"
# Fetch anonymously over HTTPS; push over SSH with arch's byrmsh key, which needs no prompt.
git remote set-url --push byrmsh "${PASEO_FORK_PUSH_URL:-git@github.com:byrmsh/paseo.git}"
git rebase --abort >/dev/null 2>&1 || true
git merge --abort >/dev/null 2>&1 || true
git fetch -q --prune origin main
git fetch -q --prune byrmsh

base="$(git rev-parse origin/main)"
branches=()
while IFS= read -r line; do branches+=("$line"); done < <(grep -Ev '^[[:space:]]*(#|$)' "$TOOLS_DIR/branches")

conflict() {
  { echo "when: $(date -u +%FT%TZ)"; echo "upstream: $base"; echo "$1"; git status --short | head -50; } > "$STATE_DIR/conflict"
  git rebase --abort >/dev/null 2>&1 || true
  git merge --abort >/dev/null 2>&1 || true
  log "CONFLICT: $1 (nothing pushed)"
  exit 2
}

for b in "${branches[@]}"; do
  git checkout -q -B "$b" "byrmsh/$b"
  git rebase -q "$base" >/dev/null 2>&1 || conflict "rebase of $b onto upstream main"
done

git checkout -q --detach "$base"
for b in "${branches[@]}"; do
  git merge -q --no-ff --no-edit -m "fork: merge $b" "$b" >/dev/null 2>&1 || conflict "merge of $b into fork"
done
git branch -q -f fork HEAD

# Leave fork alone when its content is unchanged, so consumers don't rebuild for nothing.
if git rev-parse -q --verify byrmsh/fork >/dev/null \
   && [ "$(git rev-parse fork^{tree})" = "$(git rev-parse byrmsh/fork^{tree})" ]; then
  push_fork=()
else
  push_fork=("+fork:refs/heads/fork")
fi

refspecs=("$base:refs/heads/main" ${push_fork[@]+"${push_fork[@]}"})
for b in "${branches[@]}"; do
  [ "$(git rev-parse "$b")" = "$(git rev-parse "byrmsh/$b")" ] || refspecs+=("+$b:refs/heads/$b")
done
if [ -n "${PASEO_FORK_DRY_RUN:-}" ]; then
  log "dry run, would push: ${refspecs[*]}"
  exit 0
fi
git push -q byrmsh "${refspecs[@]}"
rm -f "$STATE_DIR/conflict"
git rev-parse fork > "$STATE_DIR/fork-head"
log "ok: upstream $(git rev-parse --short "$base"), fork $(git rev-parse --short fork)${push_fork[*]+ (pushed)}"
