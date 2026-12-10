#!/usr/bin/env bash
# Run by paseo-fork-sync.service. Wraps sync.sh: skips while a conflict resolver agent is
# still open (it works in the same clone), starts one on a conflict (exit 2), and asks the
# daemon updater to look at `fork` after a clean sync.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ -n "$(open_resolvers)" ]; then
  log "a conflict resolver agent is still open; skipping this sync"
  exit 0
fi

"$TOOLS_DIR/sync.sh"
rc=$?
case "$rc" in
  0)
    systemctl --user start --no-block paseo-fork-daemon-update.service
    ;;
  2)
    prompt="$(cat "$TOOLS_DIR/arch/resolver-prompt.md")"$'\n\nThe conflict file says:\n\n'"$(cat "$STATE_DIR/conflict")"
    paseo_cli run --no-wait --provider claude --mode auto \
      --title "Resolve paseo fork sync conflict" \
      --label paseo-fork=resolver --cwd "$CLONE" -q "$prompt" \
      && log "started a conflict resolver agent" \
      || { log "could not start a resolver agent"; exit 1; }
    ;;
  *)
    exit "$rc"
    ;;
esac
