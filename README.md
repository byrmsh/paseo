# paseo fork tools

Keeps `byrmsh/paseo` following upstream `getpaseo/paseo` with our feature branches on top.

| Branch | What it is |
| --- | --- |
| `main` | Mirror of upstream `main`. |
| `feat/*` listed in [`branches`](branches) | Our changes, rebased onto upstream `main` on every sync. |
| `fork` | Upstream `main` with each feature branch merged in. This is what machines build and run. |
| `fork-tools` | This branch. |

## Pieces

- [`sync.sh`](sync.sh) runs on `arch` from a systemd user timer. It mirrors `main`, rebases the feature branches, rebuilds `fork` and pushes. On a conflict it pushes nothing, so `fork` stays at the last good state, and it writes the details to `~/.local/state/paseo-fork/conflict`. `PASEO_FORK_DRY_RUN=1` shows what it would push.
- [`mac-update.sh`](mac-update.sh) runs on the Mac from [`launchd/sh.bayram.paseo-fork-update.plist`](launchd/sh.bayram.paseo-fork-update.plist), once an hour. When `fork` moves it builds `Paseo.app`, then installs it once the Mac has been idle for 20 minutes. The installed commit is in `Paseo.app/Contents/Resources/fork-commit`, and the previous app is kept in `~/Backups/paseo-fork-previous.app`. Pass `--force` to build and install right away. Log: `~/Library/Logs/paseo-fork-update.log`.
- On `arch` the daemon runs from the `fork` branch too, updated by its own timer (see `arch/`).

## Adding a feature

Branch from upstream `main`, push it to `byrmsh`, and add its name to `branches`.
