# Cleanup of build output

Every checkout (the main folder, each worktree, the local CI's) has build output of its own, and many tools never delete
old output. Each project decides what to delete: it names a script in `openspec/config.yaml`, and the OpenSpec dashboard
runs it.

```yaml
cleanup:
  run: sh tools/cleanup.sh
  timeoutMin: 10          # optional
  warnGb: 10              # optional: see "The disk check"
```

## When it runs

In the root of a checkout, with `OPENSPEC_CLEANUP` set to:

- `local-ci`: after a run of the local CI on this computer, in its worktree. The output is in the run's log.
- `project`: after an approval, in the main folder and in each worktree, once no Claude Code session works there.
- `worktree`: before a finished worktree is removed. Its files go anyway: only for what lives outside the folder, e.g.
  containers, images or volumes named after it.

Its exit code never changes the result of a gate. Without the dashboard, run it by hand after a milestone.

## The disk check

A small project whose folder grows by tens of GB has a bug in its build, not much code. So its size (the main folder and its
worktrees) is recorded before a milestone starts, and compared once the milestone is in main and the cleanup ran.

```sh
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
rec="$main/.git/openspec-dashboard/disk/<milestone id>"
size() { du -skxc "$main" "$main.worktrees" 2>/dev/null | tail -1 | cut -f1; }   # KB
mkdir -p "$(dirname "$rec")"; [ -e "$rec" ] || size > "$rec"                     # at the start
echo "$(( ($(size) - $(cat "$rec")) / 1048576 )) GB more"                        # at the end
```

The dashboard does both by itself and keeps a record that is there. Over the limit, its overview shows a warning on the
project's card, with **Find the leftovers…** for a new session that looks for the cause and fixes it as a bugfix.

## Setting it up

1. **Measure first**, after a few builds and again after a few more: `du -sh` of the ignored folders
   (`git status --ignored --short`). Fast growth without much new code has a cause: look for it before you delete.
2. **Fix the cause** in the build's settings when there is one (see Rust below).
3. **Write the script** and show it to the user before the first run, with what it deletes and how long the next build
   takes afterwards. Rules:
   - only ignored output that a build makes again; name the folders, never `git clean -x` (it also deletes local settings
     and data);
   - only above a size limit, so that the next build is usually still incremental;
   - nothing shared with other projects (global caches, `podman image prune`) without the user's OK;
   - nothing when a build is running that the dashboard does not know about.

## Example: Rust

```sh
#!/bin/sh
# Deletes cargo's development builds above a limit; release builds stay.
set -eu
[ "${OPENSPEC_CLEANUP:-}" = worktree ] && exit 0
if pgrep -x cargo >/dev/null || pgrep -x rustc >/dev/null; then echo "a build is running"; exit 0; fi
limit_gb=15
for t in target; do # add other target folders, e.g. one that a container uses
  [ -d "$t" ] && [ ! -L "$t" ] || continue
  gb=$(($(du -sk "$t" | cut -f1) / 1048576))
  echo "$t: $gb GB (limit $limit_gb)"
  [ "$gb" -lt "$limit_gb" ] || rm -rf "$t/debug/build" "$t/debug/deps" "$t/debug/incremental" "$t/llvm-cov-target"
done
```

**The cause on macOS:** cargo's development builds keep the object files for the debugger
(`split-debuginfo = "unpacked"`), and with some versions (seen with Rust 1.100) every compile gives them new names, so all
old ones stay: easily 100 GB in a few days. To check: `find target/debug -name '*.rcgu.o' | wc -l` before and after a small
change. This in the workspace's `Cargo.toml` stops it (panic messages keep file and line, backtraces only the function
names; `"packed"` keeps both, with slower linking):

```toml
[profile.dev]
split-debuginfo = "off"
```

## Other builds

- **Node:** `node_modules/.cache`, `dist`, test reports and videos of browser tests.
- **Gradle / Maven:** `build` / `target` of the modules; not the shared `~/.gradle` and `~/.m2`.
- **Containers:** untagged images of the project's own builds, by a label the build sets
  (`podman image prune --filter label=<project>`). With Podman on macOS the space is free only after
  `podman machine ssh sudo fstrim -av`.
