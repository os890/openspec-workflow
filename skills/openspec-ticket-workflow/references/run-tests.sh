#!/usr/bin/env bash
# run-tests 1 — runs a test script and prints what the OpenSpec dashboard needs to know about it, so that the script
# itself knows nothing of the dashboard. Comes with the openspec-ticket-workflow skill (references/test-scripts.md);
# a project has an unchanged copy, tools/run-tests.sh.
#
# Usage, in the project's folder:  tools/run-tests.sh [--prepare '<command>'] -- <test command> [arguments]
#
#   --prepare   what has to be there before the tests (building them): runs first, is no test time
#
# The output and the exit code are those of the command. Added to the output:
#   ## tests start <UTC time>
#   ## tests quiet <n>s                          every minute in which the command prints nothing
#   ## tests end <UTC time> (started <UTC time>)
#   ## tests result exit <code>: <test command>
set -u
QUIET=${RUN_TESTS_QUIET:-60}   # seconds
prepare=
while [ $# -gt 0 ]; do
  case "$1" in
    --prepare) [ $# -ge 2 ] || { echo "run-tests: --prepare needs a command" >&2; exit 2; }; prepare=$2; shift 2 ;;
    --) shift; break ;;
    *) echo "run-tests: unknown option $1 (the test command comes after --)" >&2; exit 2 ;;
  esac
done
[ $# -gt 0 ] || { echo "usage: run-tests.sh [--prepare '<command>'] -- <test command> [arguments]" >&2; exit 2; }

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
work=$(mktemp -d) || exit 1
t0= watch= tee=
finish() {
  code=$?
  trap - EXIT; trap '' INT TERM HUP
  [ -z "$watch" ] || kill "$watch" 2>/dev/null
  # what is still on its way through the pipe; a program left running in the background does not hold it up
  if [ -n "$tee" ]; then
    n=0; while kill -0 "$tee" 2>/dev/null && [ $n -lt 20 ]; do sleep 0.1; n=$((n + 1)); done
    kill "$tee" 2>/dev/null
  fi
  [ -z "$(tail -c 1 "$work/log" 2>/dev/null)" ] || echo # the lines below stand on their own
  [ -z "$t0" ] || echo "## tests end $(now) (started $t0)"
  echo "## tests result exit $code: $cmd"
  record "$code"
  rm -rf "$work"
  exit "$code"
}
# which version of the script ran, for the dashboard's hint before a review: "changed, and never ran green". Only where
# the dashboard keeps its files for this repository already; its own runs it knows itself
record() {
  [ -n "$t0" ] && [ -n "$blob" ] && [ -z "${OPENSPEC_LOCAL_CI:-}" ] || return 0
  dir="$(git rev-parse --git-common-dir 2>/dev/null)/openspec-dashboard"
  [ -d "$dir" ] && printf '%s\t%s\t%s\t%s\n' "$(now)" "$1" "$blob" "$cmd" >>"$dir/test-runs.tsv" 2>/dev/null
  return 0
}
blob=
[ ! -f "$1" ] || blob=$(git hash-object -- "$1" 2>/dev/null)   # before it runs: it may be edited meanwhile
cmd=${*//$'\n'/ }
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [ -n "$prepare" ]; then
  bash -c "$prepare" || exit $?
fi

mkfifo "$work/out" && : >"$work/log" || exit 1
tee "$work/log" <"$work/out" &
tee=$!
(
  trap 'exit 0' TERM
  size=0 still=0
  while sleep 1; do
    s=$(wc -c <"$work/log") || exit 0
    if [ "$s" != "$size" ]; then size=$s still=0; continue; fi
    still=$((still + 1))
    [ $((still % QUIET)) -ne 0 ] || echo "## tests quiet ${still}s"
  done
) &
watch=$!
t0=$(now)
echo "## tests start $t0"
"$@" >"$work/out" 2>&1
exit $?
