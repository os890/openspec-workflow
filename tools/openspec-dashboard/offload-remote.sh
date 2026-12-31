#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
#
# OpenSpec offload: the build machine side. Self-contained; macOS (Apple silicon) only.
#
#   ./offload-remote.sh check      what is there, what is missing (changes nothing)
#   ./offload-remote.sh [setup]    check, install and harden what is missing, check again (the default in Terminal)
#   ./offload-remote.sh uninstall  remove the SSH key, the SSH and firewall rules and the Bonjour entry (keeps Homebrew,
#                                  Podman, the JDKs and the build folders)
#   setup-node                     run by the main Mac through openspec-node.pl, after a yes there: the tools and the offload
#                                  commands only; SSH, the firewall and Bonjour stay as they are
#   serve                          run by sshd as the forced command of the main Mac's key; never by hand
#
# The main Mac creates a filled-in copy (its public key, the LAN, its JDKs and images):
#   node tools/openspec-dashboard/offload.mjs setup-script     (or: dashboard › offload icon › Set up a build Mac)
# Copy that file to this Mac (AirDrop, a USB stick) and run it in Terminal: bash offload-setup.command
# It asks only for what it cannot decide itself: the administrator password, and a yes before it changes how this Mac
# can be reached over SSH (keys only, this account only, the LAN only).
#
# What the main Mac's key may do here (nothing else; no shell, no forwarding, only from the LAN):
#   ping [dir]                       state of this Mac as one JSON line
#   tree <dir>                       the files there: size, time and name (version 5)
#   put <dir>                        a tar of changed project files on stdin, the full file list inside
#   run <dir> <cwd> <java> <cmd> <env> <job>   the build, its output streamed, its exit code returned
#   run … <job> <limit> keep         the same, but it goes on without the connection, and its output and result are kept
#                                    under the job's id for a week (version 6; the full gates of the local CI)
#   state <job>                      of such a run: running | done <exit code> <bytes of output> <end time> | unknown
#   follow <job> <offset>            its output from that byte on, until it ends
#   stop <job>                       ends it
#   get <dir> <job> <exclude>        a tar of what the build changed
#   image <name>                     podman save of an image the build made
#   clean <dir>                      remove a project folder

# ---- filled in by `offload.mjs setup-script` on the main Mac (empty: detected here, or asked) ----
OSO_PUBKEY=''
OSO_LAN=''
OSO_JDKS=''
OSO_IMAGES=''
OSO_ROOTFUL=''
OSO_FROM=''
# ---- end ----

OSO_VERSION=6
OSO_NODE=''
HOME_DIR="${HOME:-$(eval echo "~$(id -un)")}"
BASE="$HOME_DIR/.openspec-offload"
BIN="$BASE/bin/offload-remote.sh"
KEY_TAG="openspec-offload"
SSHD_FILE=/etc/ssh/sshd_config.d/010-openspec-offload.conf
PF_FILE=/etc/pf.anchors/local.openspec-offload
PF_ANCHOR=com.apple/250.openspec-offload
PF_DAEMON=/Library/LaunchDaemons/local.openspec-offload.pf.plist
MDNS_DAEMON=/Library/LaunchDaemons/local.openspec-offload.bonjour.plist
BREW=/opt/homebrew/bin/brew
export PATH="$HOME_DIR/.cargo/bin:$HOME_DIR/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# ============================================================================ serve (forced command, no tty)

deny() { echo "offload: $*" >&2; exit 2; }
valid_dir() { case "$1" in ''|.*|*/*|*[!A-Za-z0-9._-]*) return 1 ;; esac; [ ${#1} -le 100 ]; }
valid_rel() { # a relative path inside the project, no .. anywhere
  case "/$1/" in */../*|*/./../*) return 1 ;; esac
  case "$1" in /*) return 1 ;; esac
  return 0
}
b64d() { [ "$1" = - ] && return 0; printf '%s' "$1" | /usr/bin/base64 -D 2>/dev/null; }
conf() { [ -f "$BASE/config" ] && sed -n "s/^$1=//p" "$BASE/config" | tail -1; }
slots() { local s; s=$(conf SLOTS); case "$s" in ''|*[!0-9]*) echo 1 ;; *) echo "$s" ;; esac; }
running_jobs() { # live builds (stale job files of a crashed serve are dropped)
  local n=0 f pid
  mkdir -p "$BASE/jobs"
  for f in "$BASE/jobs"/*; do
    [ -f "$f" ] || continue
    pid=$(sed -n 1p "$f")
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then n=$((n + 1)); else rm -f "$f"; fi
  done
  echo "$n"
}
java_home_of() { # JAVA_HOME of a major version: registered JDKs first, then Homebrew's
  local m="$1" d r
  r=$(/usr/libexec/java_home -v "$m" 2>/dev/null) && [ -n "$r" ] && { echo "$r"; return 0; }
  for d in /opt/homebrew/opt/openjdk@"$m" /opt/homebrew/opt/openjdk; do
    r="$d/libexec/openjdk.jdk/Contents/Home"
    [ -f "$r/release" ] && grep -q "^JAVA_VERSION=\"$m[.\"]" "$r/release" && { echo "$r"; return 0; }
  done
  return 1
}
java_majors() {
  local f out=""
  for f in /opt/homebrew/opt/openjdk*/libexec/openjdk.jdk/Contents/Home/release /Library/Java/JavaVirtualMachines/*/Contents/Home/release; do
    [ -f "$f" ] || continue
    out="$out $(sed -n 's/^JAVA_VERSION="\([0-9]*\).*/\1/p' "$f")"
  done
  echo $out | tr ' ' '\n' | sort -un | tr '\n' ' '
}
podman_state() {
  command -v podman >/dev/null 2>&1 || { echo none; return; }
  local s; s=$(podman machine inspect --format '{{.State}}' 2>/dev/null | head -1)
  echo "${s:-none}"
}
json_str() { printf '"%s"' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r\t')"; }

serve_ping() {
  local dir="$1" id="" mem cpus load free majors js="" m pm vm cpu ps used pres swap disk boot ac batt cont=0 vmgb=0
  if [ -n "$dir" ] && valid_dir "$dir" && [ -f "$BASE/work/$dir.id" ]; then id=$(cat "$BASE/work/$dir.id"); fi
  mem=$(( $(sysctl -n hw.memsize) / 1073741824 ))
  cpus=$(sysctl -n hw.ncpu)
  load=$(LC_ALL=C sysctl -n vm.loadavg | LC_ALL=C awk '{print $2}')
  free=$(df -g "$HOME_DIR" | awk 'NR==2{print $4}')
  majors=$(java_majors)
  for m in $majors; do js="$js${js:+,}$m"; done
  # what is in use now (all from macOS itself, a few milliseconds): CPU (the processes' share, VM included), memory
  # (active + wired + compressed, as Activity Monitor), memory pressure (1 normal, 2 warning, 4 critical), swap, disk
  cpu=$(ps -A -o %cpu= | LC_ALL=C awk -v n="$cpus" '{s+=$1} END {printf "%.0f", s/n}')
  ps=$(sysctl -n hw.pagesize)
  used=$(vm_stat | LC_ALL=C awk -v ps="$ps" '/Pages active/||/Pages wired down/||/Pages occupied by compressor/{gsub(/\./,"",$NF); s+=$NF} END {printf "%.1f", s*ps/1073741824}')
  pres=$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)
  swap=$(LC_ALL=C sysctl -n vm.swapusage | LC_ALL=C awk '{for(i=1;i<NF;i++) if($i=="used") {v=$(i+2); sub(/M/,"",v); printf "%.1f", v/1024}}')
  disk=$(df -g "$HOME_DIR" | awk 'NR==2{print $2}')
  boot=$(sysctl -n kern.boottime | sed 's/^{ sec = \([0-9]*\).*/\1/')
  ac=$(pmset -g batt 2>/dev/null | head -1 | grep -q 'AC Power' && echo true || echo false)
  batt=$(pmset -g batt 2>/dev/null | grep -o '[0-9]*%' | head -1 | tr -d '%')
  pm=$(command -v podman >/dev/null 2>&1 && podman machine inspect --format '{{.State}} {{.Resources.CPUs}} {{.Resources.Memory}}' 2>/dev/null | head -1)
  vm=${pm#* }; pm=${pm%% *}
  local vmc vmm; vmc=$(printf '%s' "$vm" | awk '{print $1}'); vmm=$(printf '%s' "$vm" | awk '{print $2}')
  case "$vmc" in ''|*[!0-9]*) vmc=0 ;; esac; case "$vmm" in ''|*[!0-9]*) vmm=0 ;; esac
  if [ "$pm" = running ]; then
    cont=$(podman ps -q 2>/dev/null | wc -l | tr -d ' ')
    vmgb=$(ps -A -o rss=,comm= | LC_ALL=C awk '/com.apple.Virtualization.VirtualMachine/{s+=$1} END {printf "%.1f", s/1048576}')
  fi
  printf '{"v":%s,"host":%s,"user":%s,"model":%s,"os":%s,"cpus":%s,"memGB":%s,"load":%s,"freeGB":%s,"diskGB":%s,"slots":%s,"running":%s,"podman":%s,"java":[%s],"id":%s,' \
    "$OSO_VERSION" "$(json_str "$(scutil --get LocalHostName 2>/dev/null || hostname -s)")" "$(json_str "$(id -un)")" \
    "$(json_str "$(sysctl -n machdep.cpu.brand_string 2>/dev/null)")" "$(json_str "$(sw_vers -productVersion)")" "$cpus" "$mem" "${load:-0}" "${free:-0}" "${disk:-0}" "$(slots)" "$(running_jobs)" \
    "$(json_str "${pm:-none}")" "$js" "$(json_str "$id")"
  # the tools a project's full gate may need (local CI: localCi.requires in openspec/config.yaml); found on this PATH
  local t tools=""
  for t in git cargo rustc node pnpm npm podman docker java mvn gradle python3 make; do
    command -v "$t" >/dev/null 2>&1 && tools="$tools${tools:+,}\"$t\""
  done
  printf '"cpuPct":%s,"memUsedGB":%s,"pressure":%s,"swapGB":%s,"bootT":%s,"ac":%s,"battery":%s,"vmCpus":%s,"vmMemMB":%s,"vmUsedGB":%s,"containers":%s,"tools":[%s]}\n' \
    "${cpu:-0}" "${used:-0}" "${pres:-0}" "${swap:-0}" "${boot:-0}" "$ac" "${batt:-null}" "$vmc" "$vmm" "${vmgb:-0}" "${cont:-0}" "$tools"
}

serve_has() { # which of these tools are here (local CI: those of localCi.requires that ping does not list)
  local t names
  names=$(b64d "$1")
  case "$names" in *[!A-Za-z0-9._+\ -]*) deny "bad tool name" ;; esac
  for t in $names; do command -v -- "$t" >/dev/null 2>&1 && echo "$t"; done
  return 0
}

serve_tree() { # what is there, for local CI: the main Mac sends again what a run changed and names what has to go
  valid_dir "$1" || deny "bad folder name"
  cd "$BASE/work/$1" 2>/dev/null || return 0
  find . -name .git -prune -o \( -type f -o -type l \) -print0 | xargs -0 /usr/bin/stat -f '%z:%m:%N'
}

dir_in_use() { # a build still runs in this folder (a kept one whose main Mac started anew)
  local f
  running_jobs >/dev/null # drops the files of those that are gone
  for f in "$BASE/jobs"/*; do [ -f "$f" ] && [ "$(sed -n 3p "$f")" = "$1" ] && return 0; done
  return 1
}

serve_put() {
  local dir="$1" w old new p
  valid_dir "$dir" || deny "bad folder name"
  ! dir_in_use "$dir" || { echo "offload: busy (a build still runs in this folder)" >&2; exit 75; }
  [ "$(running_jobs)" -lt "$(slots)" ] || { echo "offload: busy ($(running_jobs) of $(slots) builds running)" >&2; exit 75; }
  w="$BASE/work/$dir"; mkdir -p "$w"
  rm -rf "$w/.offload-ctl"
  # bsdtar refuses absolute paths, .. and writing through symlinks unless told otherwise (-P); we never tell it
  /usr/bin/tar -x -p -f - -C "$w" || deny "the upload broke off"
  [ -f "$w/.offload-ctl/list" ] || deny "the upload had no file list"
  new="$w/.offload-ctl/list.txt"; tr '\0' '\n' < "$w/.offload-ctl/list" | sort -u > "$new"
  old="$BASE/work/$dir.list"
  if [ -f "$old" ]; then # files of an earlier upload that are gone on the main Mac: gone here too (build output stays)
    comm -23 "$old" "$new" | while IFS= read -r p; do
      [ -n "$p" ] && valid_rel "$p" && rm -f "$w/$p"
    done
  fi
  if [ -f "$w/.offload-ctl/drop" ]; then # local CI: files an earlier run left (nothing git ignores)
    while IFS= read -r -d '' p; do
      valid_rel "$p" || continue
      rm -f "$w/$p"
      case "$p" in */*) (cd "$w" && rmdir -p "${p%/*}" 2>/dev/null) ;; esac
    done < "$w/.offload-ctl/drop"
  fi
  mv "$new" "$old"
  if [ -f "$w/.offload-ctl/id" ]; then cp "$w/.offload-ctl/id" "$BASE/work/$dir.id"; fi
  rm -rf "$w/.offload-ctl"
}

serve_run() {
  local dir="$1" cwd jm cmd envs job w wd jh line k v pid watch caf code killed="" every t limit="$7" keep="$8"
  case "$limit" in ''|*[!0-9]*|0*|???????*) limit=10800 ;; esac # seconds; 3 hours when the main Mac names none
  valid_dir "$dir" || deny "bad folder name"
  cwd=$(b64d "$2"); jm="$3"; cmd=$(b64d "$4"); envs=$(b64d "$5"); job="$6"
  valid_dir "$job" || deny "bad job id"
  [ -z "$cwd" ] || valid_rel "$cwd" || deny "bad working folder"
  [ -n "$cmd" ] || deny "no command"
  w="$BASE/work/$dir"; wd="$w${cwd:+/$cwd}"
  [ -d "$wd" ] || deny "no such folder: ${cwd:-.}"
  [ "$(running_jobs)" -lt "$(slots)" ] || { echo "offload: busy" >&2; exit 75; }
  cd "$wd" || deny "cannot enter ${cwd:-.}"
  # environment: only what a build reads, nothing that changes how programs start
  while IFS= read -r line; do
    k=${line%%=*}; v=${line#*=}
    case "$k" in MAVEN_OPTS|MAVEN_ARGS|GRADLE_OPTS|JAVA_OPTS|JAVA_TOOL_OPTIONS|CI|TZ|LANG|LC_ALL|TESTCONTAINERS_RYUK_DISABLED|QUARKUS_PROFILE) export "$k=$v" ;; esac
  done <<EOF
$envs
EOF
  case "$jm" in ''|-) ;; *[!0-9]*) deny "bad java version" ;;
    *) if jh=$(java_home_of "$jm"); then export JAVA_HOME="$jh"; export PATH="$jh/bin:$PATH"
       else echo "offload: no JDK $jm on $(scutil --get LocalHostName 2>/dev/null); using $(java -version 2>&1 | head -1)" >&2; fi ;;
  esac
  if [ "$(podman_state)" = stopped ]; then
    echo "offload: starting the Podman VM on $(scutil --get LocalHostName 2>/dev/null)…" >&2
    podman machine start >/dev/null 2>&1 || echo "offload: the Podman VM did not start" >&2
  fi
  if [ "$keep" = keep ]; then
    mkdir -p "$BASE/runs"
    find "$BASE/runs" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} + 2>/dev/null
    mkdir "$BASE/runs/$job" 2>/dev/null || deny "that job is there already"
    : > "$BASE/runs/$job/out"
    # a process group of its own, and nothing of the SSH channel open: neither its end nor that of the node app ends it
    set -m
    ( trap '' HUP; keep_run "$dir" "$job" "$cmd" "$limit" ) </dev/null >/dev/null 2>&1 &
    pid=$!
    set +m
    echo "$pid" > "$BASE/runs/$job/keeper"
    follow_run "$job" 0
  fi
  touch "$BASE/work/$dir.mark-$job"
  exec 3<&0 # the SSH channel: when it closes (the main Mac gave up or lost the network), the build stops
  set -m
  /bin/zsh -c "$cmd" </dev/null &
  pid=$!
  set +m
  printf '%s\n%s\n%s\n%s\n' "$pid" "$(date +%s)" "$dir" "$(printf '%s' "$cmd" | head -c 200 | tr '\n' ' ')" > "$BASE/jobs/$job"
  /usr/bin/caffeinate -i -s -w "$pid" &
  caf=$!
  every=$(conf WATCH_SEC); case "$every" in ''|0*|*[!0-9]*) every=30 ;; esac
  ( t0=$(date +%s) # stops the build when the channel closes, or after the limit
    while :; do
      t=$SECONDS
      IFS= read -r -t "$every" _ <&3 && continue
      # bash 3.2 (macOS) returns 1 for a timeout as for a closed channel: a timeout is the one that took its time
      [ $((SECONDS - t)) -ge $((every - 1)) ] && [ $((SECONDS - t)) -gt 0 ] && [ $(( $(date +%s) - t0 )) -lt "$limit" ] && continue
      break
    done
    kill -TERM -"$pid" 2>/dev/null && touch "$BASE/jobs/.killed-$job"; sleep 8; kill -KILL -"$pid" 2>/dev/null ) &
  watch=$!
  wait "$pid"; code=$?
  { kill "$watch" "$caf"; wait "$watch" "$caf"; } 2>/dev/null
  rm -f "$BASE/jobs/$job"
  [ -f "$BASE/jobs/.killed-$job" ] && { killed=1; rm -f "$BASE/jobs/.killed-$job"; }
  after_run
  [ "$code" -eq 255 ] && code=254 # 255 means "SSH lost" to the main Mac
  exit "$code"
}
after_run() { # with code and killed of the run
  if { [ -n "$killed" ] || [ "$code" -ge 128 ]; } && [ "$(running_jobs)" -eq 0 ] && command -v podman >/dev/null 2>&1; then
    # a stopped test run leaves its Testcontainers behind (Ryuk is often off with Podman): remove them while no build runs
    podman ps -aq --filter label=org.testcontainers=true 2>/dev/null | xargs podman rm -f >/dev/null 2>&1
  fi
}

# ---- runs that are kept: runs/<job>/ has out (the output), code ("<exit code> <end time>", once it is over), keeper and
# pid (its processes), stop (somebody wants it to end)
keep_run() { # in the background: the command, its limit, its result
  local dir="$1" job="$2" cmd="$3" limit="$4" r="$BASE/runs/$2" pid caf code killed="" t0 t1=""
  t0=$(date +%s)
  set -m
  /bin/zsh -c "$cmd" </dev/null >"$r/out" 2>&1 &
  pid=$!
  set +m
  echo "$pid" > "$r/pid"
  printf '%s\n%s\n%s\n%s\n' "$pid" "$t0" "$dir" "$(printf '%s' "$cmd" | head -c 200 | tr '\n' ' ')" > "$BASE/jobs/$job"
  /usr/bin/caffeinate -i -s -w "$pid" &
  caf=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ -z "$killed" ]; then
      if [ -f "$r/stop" ]; then killed=143; elif [ $(( $(date +%s) - t0 )) -ge "$limit" ]; then killed=124; fi
      if [ -n "$killed" ]; then t1=$(date +%s); kill -TERM -"$pid" 2>/dev/null; fi
    elif [ $(( $(date +%s) - t1 )) -ge 8 ]; then kill -KILL -"$pid" 2>/dev/null; fi
    sleep 1
  done
  wait "$pid"; code=$?
  [ -z "$killed" ] || kill -KILL -"$pid" 2>/dev/null # what is left of its process group
  kill "$caf" 2>/dev/null
  rm -f "$BASE/jobs/$job"
  after_run
  echo "${killed:-$code} $(date +%s)" > "$r/code.new" && mv "$r/code.new" "$r/code"
}
run_state() { # running | done <code> <bytes> <end time> | unknown (never there, or this Mac was restarted meanwhile)
  local r="$BASE/runs/$1" p
  [ -d "$r" ] || { echo unknown; return; }
  p=$(cat "$r/keeper" 2>/dev/null)
  if [ ! -f "$r/code" ] && { [ -z "$p" ] || kill -0 "$p" 2>/dev/null; }; then echo running; return; fi
  [ -f "$r/code" ] || { echo unknown; return; }
  set -- $(cat "$r/code")
  echo "done $1 $(( $(wc -c < "$r/out") )) $2"
}
follow_run() { # the output from a byte on, until the run is over, and its exit code (for the node app's log;
  # the main Mac asks run_state, which cannot be mistaken for the end of the connection)
  local r="$BASE/runs/$1" at="$2" size over
  while :; do
    case "$(run_state "$1")" in running) over= ;; *) over=1 ;; esac # asked first: what comes after it is still read
    size=$(( $(wc -c < "$r/out") ))
    if [ "$size" -gt "$at" ]; then
      tail -c +$((at + 1)) "$r/out" | head -c $((size - at)) || exit 0 # nobody listens any more
      at=$size
    elif [ -n "$over" ]; then
      over=$(cut -d" " -f1 "$r/code" 2>/dev/null)
      [ "${over:=1}" -ne 255 ] || over=254
      exit "$over"
    else sleep 1; fi
  done
}

serve_get() {
  local dir="$1" job="$2" ex w mark args n
  valid_dir "$dir" && valid_dir "$job" || deny "bad name"
  w="$BASE/work/$dir"; mark="$BASE/work/$dir.mark-$job"
  [ -f "$mark" ] || deny "no such build"
  ex=$(b64d "$3")
  args=""
  for n in node_modules .git .gradle .pnpm-store .cache .offload-ctl $ex; do
    case "$n" in *[!A-Za-z0-9._-]*) continue ;; esac
    args="$args -name $n -o"
  done
  cd "$w" || deny "no such folder"
  # shellcheck disable=SC2086
  find . \( ${args% -o} \) -prune -o -type f -newer "$mark" -print0 | /usr/bin/tar -c --null -T - -f -
  rm -f "$mark"
}

serve_image() {
  case "$1" in ''|*[!a-zA-Z0-9._/:@-]*) deny "bad image name" ;; esac
  podman save "$1"
}

serve() {
  umask 077
  mkdir -p "$BASE/work" "$BASE/jobs" "$BASE/log"
  local c="$SSH_ORIGINAL_COMMAND"
  case "$c" in *[!A-Za-z0-9._:/=+@\ -]*) deny "not allowed" ;; esac
  printf '%s %s %s\n' "$(date '+%F %T')" "${SSH_CLIENT%% *}" "$(printf '%s' "$c" | cut -c1-120)" >> "$BASE/log/serve.log"
  # shellcheck disable=SC2086
  set -- $c
  case "$1" in
    ping) serve_ping "$2" ;;
    has) serve_has "$2" ;;
    tree) serve_tree "$2" ;;
    put) serve_put "$2" ;;
    run) serve_run "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9" ;;
    state|follow|stop)
      valid_dir "$2" || deny "bad job id"
      case "$1" in
        state) run_state "$2" ;;
        stop) [ ! -d "$BASE/runs/$2" ] || touch "$BASE/runs/$2/stop"; echo ok ;;
        follow) case "$3" in ''|*[!0-9]*) deny "bad offset" ;; esac; [ -d "$BASE/runs/$2" ] || deny "no such run"; follow_run "$2" "$3" ;;
      esac ;;
    get) serve_get "$2" "$3" "$4" ;;
    image) serve_image "$2" ;;
    clean) valid_dir "$2" || deny "bad folder name"; rm -rf "$BASE/work/$2" "$BASE/work/$2".*; echo ok ;;
    version) echo "$OSO_VERSION" ;;
    *) deny "not allowed: $1" ;;
  esac
}

# ============================================================================ check / setup (by hand, in Terminal)

if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'; else B=; G=; Y=; R=; D=; N=; fi
ok() { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; WARNS=$((WARNS + 1)); }
bad() { printf '  %s✗%s %s\n' "$R" "$N" "$*"; FAILS=$((FAILS + 1)); }
say() { printf '\n%s%s%s\n' "$B" "$*" "$N"; }
ask_yes() { # ask_yes "question" [default y|n]
  local a d="${2:-y}"
  [ -n "$OSO_NODE" ] && return 0 # the topic was accepted at the node, and nobody is at this end to answer
  printf '%s%s%s [%s] ' "$B" "$1" "$N" "$( [ "$d" = y ] && echo Y/n || echo y/N )"
  read -r a </dev/tty || a=""
  [ -z "$a" ] && a="$d"
  case "$a" in [yYjJ]*) return 0 ;; *) return 1 ;; esac
}
die() { printf '\n%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }

lan_cidr() { # the LAN of the interface with the default route, e.g. 192.168.54.0/24
  local ifc ip mask a b c d m1 m2 m3 m4 bits=0 o
  ifc=$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')
  [ -n "$ifc" ] || return 1
  ip=$(ipconfig getifaddr "$ifc" 2>/dev/null); [ -n "$ip" ] || return 1
  mask=$(ifconfig "$ifc" | awk '/inet /{print $4; exit}') # 0xffffff00
  mask=$((mask))
  IFS=. read -r a b c d <<EOF
$ip
EOF
  m1=$(( (mask >> 24) & 255 )); m2=$(( (mask >> 16) & 255 )); m3=$(( (mask >> 8) & 255 )); m4=$(( mask & 255 ))
  for o in $m1 $m2 $m3 $m4; do while [ "$o" -gt 0 ]; do bits=$((bits + (o & 1))); o=$((o >> 1)); done; done
  echo "$((a & m1)).$((b & m2)).$((c & m3)).$((d & m4))/$bits"
}
is_private() { case "$1" in 10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*) return 0 ;; *) return 1 ;; esac; }
ram_gb() { echo $(( $(sysctl -n hw.memsize) / 1073741824 )); }
vm_mem_mb() { local g; g=$(( $(ram_gb) / 2 )); [ "$g" -gt 12 ] && g=12; [ "$g" -lt 4 ] && g=4; echo $((g * 1024)); }
vm_cpus() { local c; c=$(( $(sysctl -n hw.ncpu) - 2 )); [ "$c" -lt 2 ] && c=2; echo "$c"; }
default_slots() { local s; s=$(( ($(ram_gb) - $(vm_mem_mb) / 1024 - 4) / 4 )); [ "$s" -lt 1 ] && s=1; [ "$s" -gt 3 ] && s=3; echo "$s"; }
remote_login_on() { nc -z -G 2 127.0.0.1 22 >/dev/null 2>&1; }
key_installed() { [ -f "$HOME_DIR/.ssh/authorized_keys" ] && grep -q "$KEY_TAG" "$HOME_DIR/.ssh/authorized_keys"; }

check() { # $1 = "before" | "after" | "" ; read-only
  FAILS=0; WARNS=0
  local v arch ram free lan s
  say "System"
  v=$(sw_vers -productVersion); arch=$(uname -m); ram=$(ram_gb); free=$(df -g "$HOME_DIR" | awk 'NR==2{print $4}')
  case "${v%%.*}" in 1[3-9]|2[0-9]) ok "macOS $v" ;; *) bad "macOS $v (13 or newer needed)" ;; esac
  [ "$arch" = arm64 ] && ok "Apple silicon ($(sysctl -n machdep.cpu.brand_string 2>/dev/null))" || bad "$arch (Apple silicon needed)"
  [ "$ram" -ge 16 ] && ok "$ram GB memory" || warn "$ram GB memory (16 GB or more recommended)"
  [ "$free" -ge 60 ] && ok "$free GB free disk" || { [ "$free" -ge 25 ] && warn "$free GB free disk (60 GB or more recommended)" || bad "$free GB free disk (25 GB at least)"; }
  if id -Gn | tr ' ' '\n' | grep -qx admin; then ok "$(id -un) is an administrator"; else bad "$(id -un) is no administrator (setup needs one)"; fi
  lan=$(lan_cidr) && { is_private "${lan%/*}" && ok "LAN $lan" || bad "$lan is no private network"; } || bad "no network with a default route"
  [ -n "$OSO_LAN" ] && [ -n "$lan" ] && [ "$OSO_LAN" != "$lan" ] && warn "the main Mac sees the LAN as $OSO_LAN, this Mac as $lan"

  say "Tools"
  [ -x "$BREW" ] && ok "Homebrew $($BREW --version 2>/dev/null | head -1 | awk '{print $2}')" || bad "Homebrew is missing"
  xcode-select -p >/dev/null 2>&1 && ok "Command Line Tools" || warn "Command Line Tools are missing (Homebrew installs them)"
  s=$(java_majors); [ -n "$s" ] && ok "JDK $s" || bad "no JDK"
  if command -v podman >/dev/null 2>&1; then
    ok "$(podman --version)"
    case "$(podman_state)" in
      running) ok "Podman VM running" ;; stopped) ok "Podman VM there (started when a build needs it)" ;; *) bad "no Podman VM" ;;
    esac
  else bad "Podman is missing"; fi
  /usr/bin/tar --version 2>/dev/null | grep -q bsdtar && ok "bsdtar" || bad "tar is not bsdtar"

  if [ -z "$OSO_NODE" ]; then
  say "Access (only the main Mac, only from the LAN)"
  remote_login_on && ok "Remote Login (SSH) is on" || bad "Remote Login (SSH) is off"
  key_installed && ok "the main Mac's key is allowed, restricted to the offload commands" || bad "the main Mac's key is not installed"
  if [ -f "$SSHD_FILE" ]; then ok "SSH: keys only, $(sed -n 's/^AllowUsers //p' "$SSHD_FILE")"; else bad "SSH is not restricted ($SSHD_FILE is missing)"; fi
  [ -f "$PF_FILE" ] && [ -f "$PF_DAEMON" ] && ok "packet filter: connections from outside the LAN are refused" || bad "the packet filter rules are missing"
  s=$(/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null)
  case "$s" in *enabled*|*"State = 1"*) ok "application firewall on" ;; *) bad "application firewall off" ;; esac
  s=$(/usr/libexec/ApplicationFirewall/socketfilterfw --getstealthmode 2>/dev/null)
  case "$s" in *enabled*|*on*) ok "stealth mode on" ;; *) warn "stealth mode off" ;; esac
  [ -f "$MDNS_DAEMON" ] && ok "visible to the dashboard on the LAN (Bonjour)" || warn "not announced on the LAN (Bonjour)"
  fi
  [ -x "$BIN" ] && ok "offload $("$BIN" version 2>/dev/null || echo ?) in $BASE ($(slots) build(s) at a time)" || bad "the offload commands are not installed"

  if [ "$1" = after ] && [ -x "$BIN" ]; then
    say "Self-test"
    s=$(SSH_ORIGINAL_COMMAND=ping "$BIN" serve 2>&1) && case "$s" in '{"v":'*) ok "ping: $s" ;; *) bad "ping: $s" ;; esac || bad "ping failed: $s"
    s=$(SSH_ORIGINAL_COMMAND='ls /' "$BIN" serve 2>&1) && bad "a foreign command was run" || ok "foreign commands are refused ($s)"
    if [ "$(podman_state)" = running ]; then
      s=$(podman images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -v '<none>' | head -1)
      if [ -n "$s" ]; then podman run --rm --entrypoint true "$s" >/dev/null 2>&1 && ok "a container starts ($s)" || warn "a test container did not start ($s)"; fi
    fi
  fi
  printf '\n'
  if [ "$FAILS" -eq 0 ]; then printf '%s✓ Ready%s%s\n' "$G" "$N" "$( [ "$WARNS" -gt 0 ] && echo " ($WARNS hint(s))")"
  else printf '%s✗ %s thing(s) missing%s\n' "$R" "$FAILS" "$N"; fi
  return "$FAILS"
}

write_root() { # write_root <file> <mode>  (content on stdin)
  local t; t=$(mktemp) || return 1
  cat > "$t" && sudo install -m "$2" -o root -g wheel "$t" "$1"; local r=$?
  rm -f "$t"; return $r
}

setup() {
  local lan me host pub ok_access=1 t
  me=$(id -un); host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
  printf '%sOpenSpec offload: set up %s as a build Mac%s\n' "$B" "$host" "$N"
  [ -n "$OSO_FROM" ] && printf 'for builds started on %s\n' "$OSO_FROM"
  say "Check before"; check before
  [ "$(uname -m)" = arm64 ] || die "Apple silicon only."
  id -Gn | tr ' ' '\n' | grep -qx admin || die "Run this in an administrator account (the one the builds should run in)."
  lan=$(lan_cidr) || die "No network with a default route."
  is_private "${lan%/*}" || die "$lan is no private network; this Mac must be in the LAN of the main Mac."
  [ -n "$OSO_LAN" ] && [ "$OSO_LAN" != "$lan" ] && { ask_yes "The main Mac is in $OSO_LAN, this Mac in $lan. Allow $lan?" n || die "Connect both Macs to the same network first."; }

  pub="$OSO_PUBKEY"
  if [ -z "$pub" ]; then
    printf '\nThe public key of the main Mac is needed (on the main Mac: node tools/openspec-dashboard/offload.mjs key).\n'
    printf '%sPaste it (one line, ssh-ed25519 …):%s ' "$B" "$N"; read -r pub </dev/tty
  fi
  case "$pub" in ssh-ed25519\ *) ;; *) die "That is not an ssh-ed25519 public key." ;; esac
  pub=$(printf '%s' "$pub" | awk '{print $1" "$2}')

  say "Administrator password"
  printf 'Needed for: SSH rules, packet filter, firewall, Bonjour entry%s.\n' "$( [ -x "$BREW" ] || echo ', Homebrew')"
  sudo -v || die "No administrator rights."
  ( while kill -0 $$ 2>/dev/null; do sudo -n -v 2>/dev/null; sleep 50; done ) &

  setup_tools "$lan"

  say "SSH access"
  printf 'From now on this Mac accepts SSH only\n  · with a key (no passwords),\n  · for the account %s,\n  · from %s.\n' "$me" "$lan"
  printf 'If you reach this Mac over SSH yourself (with a password, another account, from elsewhere), that stops working.\n'
  if ask_yes "Restrict SSH like this?" y; then
    mkdir -p "$HOME_DIR/.ssh"; chmod 700 "$HOME_DIR/.ssh"; touch "$HOME_DIR/.ssh/authorized_keys"; chmod 600 "$HOME_DIR/.ssh/authorized_keys"
    t=$(mktemp); grep -v "$KEY_TAG" "$HOME_DIR/.ssh/authorized_keys" > "$t"
    printf 'command="%s serve",from="%s",restrict %s %s\n' "$BIN" "$lan" "$pub" "$KEY_TAG" >> "$t"
    cat "$t" > "$HOME_DIR/.ssh/authorized_keys"; rm -f "$t"
    ok "the main Mac's key: only the offload commands, only from $lan"
    grep -q '^Include /etc/ssh/sshd_config.d/\*' /etc/ssh/sshd_config || die "/etc/ssh/sshd_config does not include sshd_config.d (macOS 13 or newer does)."
    write_root "$SSHD_FILE" 644 <<EOF
# OpenSpec offload (offload-remote.sh): keys only, one account, the LAN only. Remove with: offload-remote.sh uninstall
PubkeyAuthentication yes
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers $me@$lan
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding no
AllowStreamLocalForwarding no
PermitTunnel no
PermitUserEnvironment no
MaxAuthTries 3
LoginGraceTime 20
ClientAliveInterval 15
ClientAliveCountMax 4
EOF
    if sudo /usr/sbin/sshd -t 2>/tmp/oso-sshd.$$; then ok "sshd: keys only, $me@$lan"
    else cat /tmp/oso-sshd.$$ >&2; sudo rm -f "$SSHD_FILE"; rm -f /tmp/oso-sshd.$$; die "sshd did not accept the rules (removed them again)."; fi
    rm -f /tmp/oso-sshd.$$
    sudo dseditgroup -o read com.apple.access_ssh >/dev/null 2>&1 || sudo dseditgroup -o create -q com.apple.access_ssh 2>/dev/null
    sudo dseditgroup -o edit -a "$me" -t user com.apple.access_ssh 2>/dev/null && ok "Remote Login: only for $me"
    if ! remote_login_on; then
      sudo systemsetup -setremotelogin on >/dev/null 2>&1 || { sudo launchctl enable system/com.openssh.sshd 2>/dev/null; sudo launchctl bootstrap system /System/Library/LaunchDaemons/ssh.plist 2>/dev/null; }
      sleep 1
    fi
    if ! remote_login_on; then
      printf '\n%sTurn on Remote Login:%s System Settings › General › Sharing › Remote Login (opening it now).\n' "$B" "$N"
      open "x-apple.systempreferences:com.apple.Sharing-Settings.extension" 2>/dev/null
      printf 'Press Return once it is on… '; read -r _ </dev/tty
    fi
    remote_login_on && ok "Remote Login is on" || bad "Remote Login is still off"
  else ok_access=""; warn "SSH left as it was: the main Mac cannot use this Mac yet"; fi

  say "Firewall"
  write_root "$PF_FILE" 644 <<EOF
# OpenSpec offload (offload-remote.sh): SSH only from the LAN; no new TCP connection from outside the LAN at all.
pass in quick on lo0 all
pass in quick inet proto tcp from $lan to any port 22
block return in quick proto tcp from any to any port 22
block return in quick inet proto tcp from ! $lan to any flags S/SA
block return in quick inet6 proto tcp from ! fe80::/10 to any flags S/SA
EOF
  if sudo /sbin/pfctl -q -n -a "$PF_ANCHOR" -f "$PF_FILE" 2>/dev/null; then
    write_root "$PF_DAEMON" 644 <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.openspec-offload.pf</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string>
    <string>/sbin/pfctl -s info 2>/dev/null | grep -q 'Status: Enabled' || /sbin/pfctl -E; /sbin/pfctl -q -a $PF_ANCHOR -f $PF_FILE</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>300</integer>
</dict></plist>
EOF
    sudo launchctl bootout system "$PF_DAEMON" 2>/dev/null; sudo launchctl bootstrap system "$PF_DAEMON" 2>/dev/null
    sleep 1
    sudo /sbin/pfctl -a "$PF_ANCHOR" -s rules 2>/dev/null | grep -q 'port = 22' && ok "packet filter: SSH only from $lan, nothing new from outside the LAN (re-applied every 5 minutes)" || bad "the packet filter rules did not load"
  else bad "pfctl did not accept the rules"; fi
  sudo /usr/libexec/ApplicationFirewall/socketfilterfw --setglobalstate on >/dev/null && ok "application firewall on"
  sudo /usr/libexec/ApplicationFirewall/socketfilterfw --setstealthmode on >/dev/null && ok "stealth mode on (no answer to pings and port scans)"
  sudo pmset -a womp 1 2>/dev/null && ok "wakes for network access (SSH wakes it from sleep where the network allows)"

  say "Bonjour"
  write_root "$MDNS_DAEMON" 644 <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.openspec-offload.bonjour</string>
  <key>UserName</key><string>$me</string>
  <key>ProgramArguments</key><array><string>/usr/bin/dns-sd</string><string>-R</string><string>$host</string><string>_openspec-offload._tcp</string><string>local</string><string>22</string><string>v=$OSO_VERSION</string><string>user=$me</string></array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/dev/null</string><key>StandardErrorPath</key><string>/dev/null</string>
</dict></plist>
EOF
  sudo launchctl bootout system "$MDNS_DAEMON" 2>/dev/null; sudo launchctl bootstrap system "$MDNS_DAEMON" 2>/dev/null && ok "announced as $host (_openspec-offload._tcp)"

  say "Check after"
  check after; local r=$?
  if [ "$r" -eq 0 ] && [ -n "$ok_access" ]; then
    printf '\n%sOn the main Mac:%s dashboard › offload icon › add %s.local (or: node tools/openspec-dashboard/offload.mjs add %s.local --user %s)\n' "$B" "$N" "$host" "$host" "$me"
    printf 'Compare the fingerprint it shows with this one:\n  %s\n' "$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub 2>/dev/null | awk '{print $2}')"
  fi
  return "$r"
}

setup_tools() { # Homebrew, the JDKs, Podman with its VM and images, the offload commands; $1 = the LAN
  say "Homebrew"
  if [ -x "$BREW" ]; then ok "there"
  else
    ask_yes "Homebrew is missing. Install it with its official installer (from github.com/Homebrew)?" y || die "Homebrew is needed for Podman and the JDKs."
    NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || die "Homebrew did not install."
    ok "installed"
  fi

  say "JDKs and Podman"
  local f want="${OSO_JDKS:-openjdk}"
  for f in $want podman; do
    if $BREW list --formula "$f" >/dev/null 2>&1; then ok "$f $($BREW list --versions "$f" | awk '{print $2}')"
    else printf '  installing %s…\n' "$f"; $BREW install --quiet "$f" >/dev/null && ok "$f installed" || bad "$f did not install"; fi
  done

  say "Podman VM"
  if [ "$(podman_state)" = none ]; then
    printf '  creating it: %s CPUs, %s GB, 100 GB disk%s…\n' "$(vm_cpus)" "$(( $(vm_mem_mb) / 1024 ))" "$( [ "$OSO_ROOTFUL" = true ] && echo ', rootful')"
    podman machine init --cpus "$(vm_cpus)" --memory "$(vm_mem_mb)" --disk-size 100 $( [ "$OSO_ROOTFUL" = true ] && echo --rootful ) >/dev/null && ok "created" || bad "podman machine init failed"
  else ok "there"; fi
  [ "$(podman_state)" = running ] || { podman machine start >/dev/null 2>&1 && ok "started" || bad "did not start"; }
  if [ -n "$OSO_IMAGES" ] && [ "$(podman_state)" = running ]; then
    for t in $OSO_IMAGES; do
      podman image exists "$t" 2>/dev/null && { ok "$t"; continue; }
      printf '  pulling %s…\n' "$t"; podman pull -q "$t" >/dev/null 2>&1 && ok "$t" || warn "$t did not pull (pulled by the first build that needs it)"
    done
  fi

  say "Offload commands"
  mkdir -p "$BASE/bin" "$BASE/work" "$BASE/jobs" "$BASE/log"; chmod 700 "$BASE"
  if [ "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")" != "$BIN" ]; then cp "$0" "$BIN"; fi
  chmod 700 "$BIN"
  [ -f "$BASE/config" ] || printf 'SLOTS=%s\nLAN=%s\n' "$(default_slots)" "$1" > "$BASE/config"
  sed -i '' "s|^LAN=.*|LAN=$1|" "$BASE/config"
  ok "$BIN ($(slots) build(s) at a time; change SLOTS in $BASE/config)"
}

setup_node() { # through openspec-node.pl: no terminal; sudo asks at the node
  OSO_NODE=1
  local lan
  [ "$(uname -m)" = arm64 ] || die "Apple silicon only."
  id -Gn | tr ' ' '\n' | grep -qx admin || die "The app has to run in an administrator account (the one the builds should run in)."
  lan=$(lan_cidr) || die "No network with a default route."
  setup_tools "$lan"
  say "Check after"
  check after
}

uninstall() {
  sudo -v || die "No administrator rights."
  [ -f "$HOME_DIR/.ssh/authorized_keys" ] && { t=$(mktemp); grep -v "$KEY_TAG" "$HOME_DIR/.ssh/authorized_keys" > "$t"; cat "$t" > "$HOME_DIR/.ssh/authorized_keys"; rm -f "$t"; }
  sudo rm -f "$SSHD_FILE"
  sudo launchctl bootout system "$PF_DAEMON" 2>/dev/null; sudo rm -f "$PF_DAEMON"; sudo /sbin/pfctl -q -a "$PF_ANCHOR" -F all 2>/dev/null; sudo rm -f "$PF_FILE"
  sudo launchctl bootout system "$MDNS_DAEMON" 2>/dev/null; sudo rm -f "$MDNS_DAEMON"
  printf 'Removed the key, the SSH and packet filter rules and the Bonjour entry. Kept: Homebrew, Podman, the JDKs, %s, the firewall.\n' "$BASE"
}

case "${1:-}" in
  serve) serve ;;
  check) check ;;
  setup) setup ;;
  setup-node) setup_node ;;
  uninstall) uninstall ;;
  version) echo "$OSO_VERSION" ;;
  '') if [ -n "$SSH_ORIGINAL_COMMAND" ]; then serve; elif [ -t 0 ]; then setup; else sed -n '3,24p' "$0" | sed 's/^# \{0,1\}//'; exit 1; fi ;; # by hand without a word: the setup
  *) sed -n '3,24p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
