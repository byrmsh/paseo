# Shared by the arch scripts. Sourced, not run.
export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm/bin:/usr/local/bin:/usr/bin"
TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLONE="${PASEO_FORK_CLONE:-$HOME/Projects/paseo-fork}"
STATE_DIR="${PASEO_FORK_STATE:-$HOME/.local/state/paseo-fork}"
FORK_ROOT="${PASEO_FORK_ROOT:-$HOME/.local/share/paseo-fork}"
# The Node the repo pins (.tool-versions); the system Node is newer than the engines range.
FORK_NODE="${PASEO_FORK_NODE:-$HOME/.local/share/mise/installs/node/22.20.0/bin/node}"
mkdir -p "$STATE_DIR"
# The clone has upstream's lefthook hooks; unattended git and npm runs must not trigger them.
export LEFTHOOK=0
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }

# The CLI that matches the running daemon: the fork build once it is live, else the npm install.
paseo_cli() {
  if [ -e "$FORK_ROOT/current/packages/cli/bin/paseo" ] && [ -e "$HOME/.config/systemd/user/paseo.service.d/paseo-fork.conf" ]; then
    "$FORK_NODE" "$FORK_ROOT/current/packages/cli/bin/paseo" "$@"
  else
    "$HOME/.local/share/pnpm/bin/paseo" "$@"
  fi
}

# Open (unarchived) conflict-resolver agents, one id per line.
open_resolvers() {
  paseo_cli ls -g --background --label paseo-fork=resolver --json 2>/dev/null \
    | python3 -I -c 'import json,sys; [print(a["id"]) for a in json.load(sys.stdin)]'
}
