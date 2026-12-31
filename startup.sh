#!/bin/bash
# Starts and supervises the whole stack on one GitHub runner (about 16 GB RAM):
# Velocity proxy (port 25567), NanoLimbo auth server (port 25566) and the
# Survival server (port 25565, server/server.jar set by the panel Versions tab).
# Each server can be started, stopped or restarted alone from the panel by
# writing start|stop|restart to /tmp/mc-public/control/<name>.cmd.
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
JAVA_BIN="${JAVA_BIN:-java}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-180}"
WORK="${WORK_DIR:-/tmp/mc-public}"
CONTROL="$WORK/control"
PIDS_DIR="$WORK/pids"
mkdir -p "$CONTROL" "$PIDS_DIR"

# Memory limits (defaults use most of the 16 GB runner and leave room for the OS).
VELOCITY_XMX="${VELOCITY_XMX:-1G}"
VELOCITY_XMS="${VELOCITY_XMS:-256M}"
LIMBO_XMX="${LIMBO_XMX:-512M}"
LIMBO_XMS="${LIMBO_XMS:-128M}"
PAPER_XMX="${PAPER_XMX:-10G}"
PAPER_XMS="${PAPER_XMS:-4G}"

declare -A PIDS=()
declare -A DESIRED=()
STOPPING=0
CLEANED=0

wait_for_port() {
    local host="$1" port="$2" name="$3" waited=0
    until (exec 3<>"/dev/tcp/$host/$port") 2>/dev/null; do
        sleep 1
        waited=$((waited + 1))
        if [ "$waited" -ge "$WAIT_TIMEOUT" ]; then
            echo "[supervisor] $name did not open $host:$port in ${WAIT_TIMEOUT}s"
            return 1
        fi
    done
    echo "[supervisor] $name is listening on $host:$port"
}

# A running process can still be a zombie until we reap it; a zombie is not alive.
is_alive() {
    local pid="${1:-}"
    [ -n "$pid" ] || return 1
    kill -0 "$pid" 2>/dev/null || return 1
    local state
    state="$(sed 's/.*) //' "/proc/$pid/stat" 2>/dev/null | cut -d' ' -f1)"
    [ -n "$state" ] && [ "$state" != "Z" ] && [ "$state" != "X" ]
}

reap() {
    local pid="${1:-}"
    [ -n "$pid" ] || return 0
    wait "$pid" 2>/dev/null || true
}

start_one() {
    local name="$1" pid
    case "$name" in
        velocity)
            (cd "$ROOT/velocity" && exec "$JAVA_BIN" -Xms"$VELOCITY_XMS" -Xmx"$VELOCITY_XMX" -jar velocity-3.5.0-all.jar) \
                >> "$WORK/velocity.log" 2>&1 &
            ;;
        limbo)
            (cd "$ROOT/limbo" && exec "$JAVA_BIN" -Xms"$LIMBO_XMS" -Xmx"$LIMBO_XMX" -jar server.jar) \
                >> "$WORK/limbo.log" 2>&1 &
            ;;
        paper)
            local jar="$ROOT/server/server.jar"
            [ -f "$jar" ] || jar="$ROOT/server/versions/1.21.11/paper-1.21.11.jar"
            (cd "$ROOT/server" && exec "$JAVA_BIN" -Xms"$PAPER_XMS" -Xmx"$PAPER_XMX" -jar "$jar" --nogui) \
                >> "$WORK/paper.log" 2>&1 &
            ;;
        *)
            echo "[supervisor] unknown server: $name"
            return 1
            ;;
    esac
    pid=$!
    PIDS["$name"]="$pid"
    DESIRED["$name"]=1
    echo "$pid" > "$PIDS_DIR/$name.pid"
    echo "[supervisor $(date -u +%H:%M:%S)] Started $name (pid $pid)"
}

stop_one() {
    local name="$1" pid="${PIDS[$name]:-}"
    if [ -z "$pid" ] && [ -f "$PIDS_DIR/$name.pid" ]; then
        pid="$(cat "$PIDS_DIR/$name.pid" 2>/dev/null || true)"
    fi
    if [ -n "$pid" ] && is_alive "$pid"; then
        echo "[supervisor $(date -u +%H:%M:%S)] Stopping $name (pid $pid)..."
        kill -TERM "$pid" 2>/dev/null || true
        local waited=0
        while is_alive "$pid" && [ "$waited" -lt 40 ]; do
            sleep 1
            waited=$((waited + 1))
        done
        if is_alive "$pid"; then
            echo "[supervisor] $name did not stop in 40s; killing it"
            kill -KILL "$pid" 2>/dev/null || true
        fi
        reap "$pid"
        echo "[supervisor $(date -u +%H:%M:%S)] Stopped $name"
    fi
    PIDS["$name"]=""
    rm -f "$PIDS_DIR/$name.pid"
}

startup_cleanup() {
    [ "$CLEANED" = "1" ] && return
    CLEANED=1
    echo "[supervisor] Shutting down all servers..."
    for name in paper velocity limbo; do
        local pid="${PIDS[$name]:-}"
        [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null || true
    done
    for name in paper velocity limbo; do
        local pid="${PIDS[$name]:-}"
        if [ -n "$pid" ]; then
            local waited=0
            while is_alive "$pid" && [ "$waited" -lt 30 ]; do
                sleep 1
                waited=$((waited + 1))
            done
            is_alive "$pid" && kill -KILL "$pid" 2>/dev/null || true
            reap "$pid"
        fi
        rm -f "$PIDS_DIR/$name.pid"
    done
}

trap startup_cleanup EXIT
trap 'STOPPING=1' TERM INT

# ---------------------------------------------------------------- initial boot
rm -f "$CONTROL"/*.cmd "$PIDS_DIR"/*.pid 2>/dev/null || true
: > "$WORK/velocity.log"
: > "$WORK/limbo.log"
: > "$WORK/paper.log"

echo "[startup] Starting Velocity proxy on port 25567 (max ${VELOCITY_XMX})..."
start_one velocity
wait_for_port 127.0.0.1 25567 "Velocity" || exit 1

echo "[startup] Starting NanoLimbo auth server on port 25566 (max ${LIMBO_XMX})..."
start_one limbo
wait_for_port 127.0.0.1 25566 "NanoLimbo" || exit 1

echo "[startup] Starting the Survival server (server.jar) on port 25565 (${PAPER_XMS} to ${PAPER_XMX})..."
start_one paper

# ---------------------------------------------------------------- supervisor loop
declare -A NEXT_AUTO=()
while [ "$STOPPING" != "1" ]; do
    # 1) Handle start/stop/restart requests from the panel.
    for name in paper velocity limbo; do
        local_cmd="$CONTROL/$name.cmd"
        if [ -f "$local_cmd" ]; then
            action="$(tr -d '[:space:]' < "$local_cmd" 2>/dev/null || true)"
            rm -f "$local_cmd"
            case "$action" in
                start)
                    if is_alive "${PIDS[$name]:-}"; then
                        echo "[supervisor] $name is already running"
                        DESIRED["$name"]=1
                    else
                        start_one "$name"
                    fi
                    ;;
                stop)
                    DESIRED["$name"]=0
                    stop_one "$name"
                    ;;
                restart)
                    echo "[supervisor $(date -u +%H:%M:%S)] Restarting $name..."
                    stop_one "$name"
                    start_one "$name"
                    ;;
                *)
                    echo "[supervisor] Unknown command for $name: $action"
                    ;;
            esac
        fi
    done

    # 2) Auto-restart a server that crashed (but not one the admin stopped).
    # A pending control file cancels the auto-restart so a stop is never undone.
    now="$(date +%s)"
    for name in paper velocity limbo; do
        if [ "${DESIRED[$name]:-0}" = "1" ] && ! is_alive "${PIDS[$name]:-}" \
            && [ ! -f "$CONTROL/$name.cmd" ]; then
            last="${NEXT_AUTO[$name]:-0}"
            if [ "$now" -ge "$last" ]; then
                echo "[supervisor $(date -u +%H:%M:%S)] $name is not running; starting it again"
                reap "${PIDS[$name]:-}"
                PIDS["$name"]=""
                start_one "$name"
                NEXT_AUTO["$name"]=$((now + 5))
            fi
        fi
    done

    sleep 1
done
