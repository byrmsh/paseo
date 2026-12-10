#!/bin/bash
# Rebuild and reinstall /Applications/Paseo.app from byrmsh/paseo `fork` when it moves.
# Run by launchd (sh.bayram.paseo-fork-update). Builds in a dedicated clone, records the
# installed commit inside the bundle, keeps the previous app for rollback, and relaunches
# the app in a clean environment only if it was running.
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin

CLONE="${PASEO_FORK_CLONE:-$HOME/Projects/paseo-fork}"
APP=/Applications/Paseo.app
STAMP="$APP/Contents/Resources/fork-commit"
PREV="$HOME/Backups/paseo-fork-previous.app"
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }

if [ ! -d "$CLONE/.git" ]; then
  git clone -q -o byrmsh https://github.com/byrmsh/paseo.git "$CLONE"
fi
cd "$CLONE"
git fetch -q byrmsh fork
want="$(git rev-parse byrmsh/fork)"
have="$(cat "$STAMP" 2>/dev/null || true)"
if [ "$want" = "$have" ] && [ "${1:-}" != "--force" ]; then
  log "up to date at ${want:0:9}"
  exit 0
fi

built="$CLONE/packages/desktop/release/mac-arm64/Paseo.app"
if [ "$(cat "$built/Contents/Resources/fork-commit" 2>/dev/null)" != "$want" ]; then
  log "building ${want:0:9} (installed: ${have:-none})"
  git checkout -q --force --detach "$want"
  git clean -qfdx -e node_modules
  npm ci --no-audit --no-fund --loglevel=error
  CSC_IDENTITY_AUTO_DISCOVERY=false npm run build:desktop -- \
    --mac dir --arm64 -c.mac.notarize=false -c.mac.identity=null >/dev/null
  [ -d "$built/Contents/MacOS" ] || { log "build produced no app"; exit 1; }
  echo "$want" > "$built/Contents/Resources/fork-commit"
  codesign --force --deep -s - "$built"
fi

# Don't pull the app out from under someone using the Mac: swap only after 20 idle minutes.
idle=$(( $(ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {v=$NF} END {print v+0}') / 1000000000 ))
if pgrep -xq Paseo && [ "$idle" -lt 1200 ] && [ "${1:-}" != "--force" ]; then
  log "built ${want:0:9}; Paseo is running and the Mac was used ${idle}s ago, install deferred"
  exit 0
fi

running=0
if pgrep -xq Paseo; then
  running=1
  osascript -e 'tell application "Paseo" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do pgrep -xq Paseo || break; sleep 1; done
  pkill -x Paseo 2>/dev/null || true
fi
mkdir -p "$(dirname "$PREV")"
rm -rf "$PREV"
[ -d "$APP" ] && mv "$APP" "$PREV"
ditto "$built" "$APP"
log "installed ${want:0:9}; previous app kept at $PREV"

if [ "$running" = 1 ]; then
  env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
    /usr/bin/open -g -a "$APP"
  log "relaunched"
fi
