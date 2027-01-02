#!/bin/sh
# Takes the pictures in a container without network (README.md has the steps).
#   sh docs/screenshots/run.sh <image> [<regular expression for names>]     they go to docs/screenshots/out/
set -e
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd); mkdir -p "$here/out"
# a clock on which it is between 10 and 11 in the morning
off=$(( (10 - $(date -u +%-H) + 36) % 24 - 12 )); if [ $off -ge 0 ]; then tz="Etc/GMT-$off"; else tz="Etc/GMT+$((-off))"; fi
exec podman run --rm --init --network none --shm-size=1g -e TZ="$tz" -e OPENSPEC_CLI_JS=/opt/openspec/bin/openspec.js \
  -v "$repo:/repo:ro" -v "$here/out:/out" "$1" node --experimental-websocket --no-warnings /repo/docs/screenshots/shots.mjs /out "${2:-.}"
