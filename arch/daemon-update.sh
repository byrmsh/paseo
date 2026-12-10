#!/usr/bin/env bash
# Run by paseo-fork-daemon-update.service (its timer, and after each clean sync).
#
# When byrmsh/paseo `fork` moves: build the server and CLI from that commit in a worktree of
# ~/Projects/paseo-fork (one directory per commit under ~/.local/share/paseo-fork/builds),
# then, once no agent has a running turn, point ~/.local/share/paseo-fork/current at it and
# restart paseo.service, which the paseo-fork.conf drop-in makes run that build. Before the
# first switch it backs up ~/.paseo and the pnpm install (see arch/README.md for rollback).
# A daemon that does not come back on the new build is rolled back to the previous one.
#
#   --now          switch even if agents are mid-turn (their turns are killed)
#   --build-only   build the current `fork` and stop before switching
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

BUILDS="$FORK_ROOT/builds"
DROPIN_DIR="$HOME/.config/systemd/user/paseo.service.d"
DROPIN="$DROPIN_DIR/paseo-fork.conf"
force="${1:-}"
mkdir -p "$BUILDS" "$FORK_ROOT/bin"

exec 9>"$STATE_DIR/daemon-update.lock"
flock -n 9 || { log "another update is running"; exit 0; }

git -C "$CLONE" fetch -q byrmsh fork
want="$(git -C "$CLONE" rev-parse byrmsh/fork)"
active="$(cat "$STATE_DIR/daemon-commit" 2>/dev/null || true)"
if [ "$want" = "$active" ] && [ -e "$DROPIN" ] && [ "$(readlink -f "$FORK_ROOT/current")" = "$BUILDS/$want" ]; then
  log "daemon already runs fork ${want:0:9}"
  exit 0
fi

build="$BUILDS/$want"
if [ ! -e "$build/.paseo-fork-built" ]; then
  log "building fork ${want:0:9}"
  git -C "$CLONE" worktree prune
  if [ -e "$build" ]; then git -C "$CLONE" worktree remove --force "$build"; fi
  git -C "$CLONE" worktree add -q --detach "$build" "$want"
  (
    cd "$build"
    export PATH="$(dirname "$FORK_NODE"):$PATH"
    # The user npmrc routes installs to a private registry; the lockfile wants the public one.
    export NPM_CONFIG_USERCONFIG=/dev/null
    npm ci --no-audit --no-fund --loglevel=error
    npm run build:server >"$STATE_DIR/last-build.log" 2>&1
  ) || { log "build of ${want:0:9} failed; see $STATE_DIR/last-build.log"; exit 1; }
  version="$("$FORK_NODE" "$build/packages/cli/bin/paseo" --version)"
  echo "$version" > "$build/.paseo-fork-built"
  log "built fork ${want:0:9} (paseo $version)"
fi

if [ "$force" = "--build-only" ]; then
  log "built ${want:0:9}; --build-only, not switching"
  exit 0
fi

running="$(paseo_cli ls -g --background --json 2>/dev/null \
  | python3 -I -c 'import json,sys; print(sum(a.get("status") == "running" for a in json.load(sys.stdin)))' \
  || echo unknown)"
if [ "$running" != "0" ] && [ "$force" != "--now" ]; then
  log "built ${want:0:9}; waiting to switch, agents with a running turn: $running"
  exit 0
fi

if [ ! -s "$STATE_DIR/backup-dir" ]; then
  backup="$HOME/Backups/paseo-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup"
  tar -C "$HOME" -cf - .paseo | zstd -q -T0 -o "$backup/dot-paseo.tar.zst"
  tar -C "$HOME/.local/share/pnpm" -cf - bin/paseo global | zstd -q -T0 -o "$backup/pnpm-global.tar.zst"
  "$HOME/.local/share/pnpm/bin/paseo" --version > "$backup/pnpm-paseo-version" 2>&1 || true
  systemctl --user cat paseo.service > "$backup/paseo.service.txt"
  echo "$backup" > "$STATE_DIR/backup-dir"
  log "backed up ~/.paseo and the pnpm install to $backup"
fi

previous="$(readlink -f "$FORK_ROOT/current" 2>/dev/null || true)"
had_dropin=0; [ -e "$DROPIN" ] && had_dropin=1
ln -sfn "$build" "$FORK_ROOT/current"
printf '#!/bin/sh\nexec %s %s "$@"\n' "$FORK_NODE" "$FORK_ROOT/current/packages/cli/bin/paseo" > "$FORK_ROOT/bin/paseo"
chmod +x "$FORK_ROOT/bin/paseo"
mkdir -p "$DROPIN_DIR"
cp "$TOOLS_DIR/arch/systemd/paseo-fork.conf" "$DROPIN"
systemctl --user daemon-reload
log "switching the daemon to fork ${want:0:9} (was: ${active:0:9}${active:+ fork}${active:-npm install})"
systemctl --user restart paseo.service

healthy=0
for _ in $(seq 1 30); do
  sleep 4
  if systemctl --user is-active -q paseo.service && paseo_cli ls --json >/dev/null 2>&1; then healthy=1; break; fi
done
if [ "$healthy" = 1 ]; then
  echo "$want" > "$STATE_DIR/daemon-commit"
  log "daemon up on fork ${want:0:9} ($(paseo_cli --version))"
  # Keep the running build and the one before it; drop older ones.
  for dir in "$BUILDS"/*; do
    [ -d "$dir" ] || continue
    case "$dir" in "$build"|"$previous") continue ;; esac
    git -C "$CLONE" worktree remove --force "$dir" || true
  done
  exit 0
fi

log "daemon did not come back on fork ${want:0:9}; rolling back"
if [ -n "$previous" ] && [ -d "$previous" ] && [ "$had_dropin" = 1 ]; then
  ln -sfn "$previous" "$FORK_ROOT/current"
else
  rm -f "$DROPIN"
fi
systemctl --user daemon-reload
systemctl --user restart paseo.service
journalctl --user -u paseo.service -n 40 --no-pager > "$STATE_DIR/failed-switch.log" 2>&1 || true
exit 1
