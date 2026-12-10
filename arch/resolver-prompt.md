You were started by `paseo-fork-sync.service` on arch because the daily upstream sync of the Paseo fork hit a conflict. Nothing was pushed: `byrmsh/paseo` still holds the last good `main`, feature branches and `fork`.

Context: `~/Projects/paseo-fork` is a clone with remotes `origin` (upstream getpaseo/paseo) and `byrmsh` (the fork, push over SSH with arch's default key; never push to `origin` and never open a PR). The sync tooling is in `~/Projects/paseo-fork-tools` (read its `README.md`, `sync.sh` and `branches`). The conflict file is below and at `~/.local/state/paseo-fork/conflict`.

Do this:
1. `git fetch origin main && git fetch byrmsh`. For the branch named in the conflict file, check it out from `byrmsh/<branch>` and `git rebase origin/main`. Resolve each conflict by keeping upstream's change and re-applying our branch's intent on top of it. If the conflict is in the merge into `fork` instead, rebase the later branch in `branches` onto the earlier one's changes the same way, so the merge applies cleanly.
2. Use Node 22.20.0 (`mise exec node@22.20.0 --`); run `npm ci` with `NPM_CONFIG_USERCONFIG=/dev/null` (the user npmrc points at a private registry). Run the typecheck and the tests of the packages the branch touches (`npx vitest run --project unit <paths>` in that package, plus `--project browser` for any `*.browser.test.tsx` it owns, and `npx tsgo --noEmit -p tsconfig.json`). Fix what fails.
3. Format with `npx oxfmt <files>` from the repo root (never prettier). Push the branch with `git push --force-with-lease=<branch>:byrmsh/<branch> byrmsh <branch>`.
4. Run `~/Projects/paseo-fork-tools/sync.sh` and repeat for any further conflict until it prints `ok:`.
5. Reply with one short report: which branch conflicted, how you resolved it, the tests you ran with their results, and the pushed commits. If a resolution needs a judgment call about behaviour, stop before pushing and ask instead.
