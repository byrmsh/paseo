# arch: upstream sync and the daemon on the fork

Everything here runs as systemd user units on `arch`. Install or refresh them with `arch/install.sh` from the checkout at `~/Projects/paseo-fork-tools` (the units point into that checkout, so keep it on the `fork-tools` branch).

| Unit | When | What |
| --- | --- | --- |
| `paseo-fork-sync.timer` → `paseo-fork-sync.service` | daily at 05:00 (arch's clock, Europe/Istanbul) plus up to 30 min, `Persistent=true` | `arch/sync-service.sh`: runs `sync.sh` in `~/Projects/paseo-fork`; pushes over SSH with arch's byrmsh key. |
| `paseo-fork-daemon-update.timer` → `paseo-fork-daemon-update.service` | every 30 min, and started by the sync service after each clean sync | `arch/daemon-update.sh`: builds `fork` and switches the daemon to it when no agent is mid-turn. |

Logs: `journalctl --user -u paseo-fork-sync -u paseo-fork-daemon-update`. State: `~/.local/state/paseo-fork/` (`conflict`, `fork-head`, `daemon-commit`, `backup-dir`, `last-build.log`, `failed-switch.log`).

## Conflicts

When `sync.sh` exits 2 it has pushed nothing and written `~/.local/state/paseo-fork/conflict`. `sync-service.sh` then starts one Paseo agent (Claude, mode `auto`, cwd `~/Projects/paseo-fork`, title "Resolve paseo fork sync conflict", label `paseo-fork=resolver`) with [`resolver-prompt.md`](resolver-prompt.md) plus the conflict file. It rebases the branch, runs the affected tests, pushes, and reruns `sync.sh`. While any agent with that label is unarchived, the sync service skips its run, so the resolver has the clone to itself; archive the resolver when it is done.

## The daemon

`paseo.service` belongs to the Ansible `paseo` role (`~/Projects/Bash/ansible`), which installs `@getpaseo/cli` with pnpm and runs `~/.local/share/pnpm/bin/paseo daemon run`. `daemon-update.sh` leaves that unit and the pnpm install alone and adds a drop-in, `~/.config/systemd/user/paseo.service.d/paseo-fork.conf` (copied from [`systemd/paseo-fork.conf`](systemd/paseo-fork.conf)), whose `ExecStart` runs the fork's CLI with Node 22.20.0 from mise:

- Builds live in `~/.local/share/paseo-fork/builds/<commit>`, each a `git worktree` of `~/Projects/paseo-fork` built with `npm ci` and `npm run build:server`. `~/.local/share/paseo-fork/current` points at the live one; the previous build is kept, older ones are removed.
- `~/.local/share/paseo-fork/bin/paseo` runs the live build's CLI. The drop-in puts it first on the daemon's `PATH`, so agents' `paseo` matches the daemon; interactive shells still get the pnpm `paseo`.
- It switches only when `paseo ls -g --background` shows no agent with status `running` (`--now` overrides, `--build-only` stops before switching). If the daemon is not answering within two minutes of the restart, it puts back the previous build (or removes the drop-in on the first switch) and writes `failed-switch.log`.

## Rollback

The first switch backs up `~/.paseo` and the pnpm install to `~/Backups/paseo-<date>-<time>/`; the exact directory is in `~/.local/state/paseo-fork/backup-dir`. It holds `dot-paseo.tar.zst`, `pnpm-global.tar.zst` (`~/.local/share/pnpm/bin/paseo` and `global/`), `pnpm-paseo-version` and `paseo.service.txt` (the unit as it was).

To go back to the npm daemon:

```sh
systemctl --user disable --now paseo-fork-daemon-update.timer   # stop it switching back
rm ~/.config/systemd/user/paseo.service.d/paseo-fork.conf
systemctl --user daemon-reload
systemctl --user restart paseo.service
paseo --version                                                  # the pnpm install, e.g. 0.18.2
```

If the npm daemon cannot read `~/.paseo` after the fork migrated it, restore the backup while the daemon is stopped:

```sh
backup="$(cat ~/.local/state/paseo-fork/backup-dir)"
systemctl --user stop paseo.service
cp -a ~/.paseo ~/.paseo.fork-$(date +%Y%m%d)    # keep the fork's state; trash it once all is well
trash ~/.paseo
tar -C ~ -I zstd -xf "$backup/dot-paseo.tar.zst"
systemctl --user start paseo.service
```

If the pnpm install itself is damaged, `tar -C ~/.local/share/pnpm -I zstd -xf "$backup/pnpm-global.tar.zst"`, or reinstall the recorded version with `pnpm add -g --registry=https://registry.npmjs.org/ @getpaseo/cli@<version from pnpm-paseo-version>`.

To roll back only to the previous fork build, point `~/.local/share/paseo-fork/current` at the other directory in `builds/`, write its commit to `~/.local/state/paseo-fork/daemon-commit`, and restart `paseo.service`; disable the update timer first or it switches forward again.
