#!/usr/bin/env bash
# Install (or refresh) the arch units from this checkout and enable the timers.
# Re-run after pulling changes to arch/systemd/. The paseo.service drop-in is not installed
# here: daemon-update.sh installs it at the first switch.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="$HOME/.config/systemd/user"
mkdir -p "$dest"
for unit in paseo-fork-sync.service paseo-fork-sync.timer \
            paseo-fork-daemon-update.service paseo-fork-daemon-update.timer; do
  install -m 0644 "$here/systemd/$unit" "$dest/$unit"
done
systemctl --user daemon-reload
systemctl --user enable --now paseo-fork-sync.timer paseo-fork-daemon-update.timer
systemctl --user list-timers 'paseo-fork-*' --no-pager
