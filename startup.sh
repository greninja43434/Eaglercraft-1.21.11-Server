#!/bin/bash
# Starts the whole stack: Velocity proxy (Java + Eaglercraft WebSocket, port 25567),
# NanoLimbo auth server (port 25566) and Paper 1.21.11 survival server (port 25565).
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
JAVA_BIN="${JAVA_BIN:-java}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-180}"
VELOCITY_XMX="${VELOCITY_XMX:-1G}"
LIMBO_XMX="${LIMBO_XMX:-256M}"
PAPER_XMS="${PAPER_XMS:-2G}"
PAPER_XMX="${PAPER_XMX:-6G}"
PIDS=()

cleanup() {
    for pid in "${PIDS[@]:-}"; do
        if [ -n "$pid" ]; then
            kill "$pid" 2>/dev/null || true
        fi
    done
}
trap cleanup EXIT INT TERM

wait_for_port() {
    local host="$1" port="$2" name="$3" waited=0
    until (exec 3<>"/dev/tcp/$host/$port") 2>/dev/null; do
        sleep 1
        waited=$((waited + 1))
        if [ "$waited" -ge "$WAIT_TIMEOUT" ]; then
            echo "[startup] $name did not open $host:$port in ${WAIT_TIMEOUT}s"
            return 1
        fi
    done
    echo "[startup] $name is listening on $host:$port"
}

echo "[startup] Starting Velocity proxy on port 25567..."
cd "$ROOT/velocity" || exit 1
"$JAVA_BIN" -Xms128M -Xmx"$VELOCITY_XMX" -jar velocity-3.5.0-all.jar &
PIDS+=($!)
wait_for_port 127.0.0.1 25567 "Velocity" || exit 1

echo "[startup] Starting NanoLimbo auth server on port 25566..."
cd "$ROOT/limbo" || exit 1
"$JAVA_BIN" -Xms64M -Xmx"$LIMBO_XMX" -jar server.jar &
PIDS+=($!)
wait_for_port 127.0.0.1 25566 "NanoLimbo" || exit 1

PAPER_JAR="$ROOT/server/server.jar"
if [ ! -f "$PAPER_JAR" ]; then
    PAPER_JAR="$ROOT/server/versions/1.21.11/paper-1.21.11.jar"
fi

echo "[startup] Starting Paper 1.21.11 server on port 25565..."
cd "$ROOT/server" || exit 1
"$JAVA_BIN" -Xms"$PAPER_XMS" -Xmx"$PAPER_XMX" -jar "$PAPER_JAR" --nogui

echo "------------------------------------------------------------------------------"
echo "You have stopped the server!"
echo "(origin: /stop or \"ctrl + c\", or server crashed either on startup or from in-game actions.)"
echo "(message origin: startup.sh)"
echo "Paper Server was stopped after starting so this message appeared."
echo "You can edit this message inside startup.sh"
echo "bye!"
echo "------------------------------------------------------------------------------"
echo "Everything Successfully (Probably) Stopped."
