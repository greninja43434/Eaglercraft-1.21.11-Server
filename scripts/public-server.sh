#!/usr/bin/env bash
# Starts the Minecraft server stack, opens public tunnels and publishes the live
# join addresses to the "status" branch. Used by .github/workflows/public-server.yml.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export JAVA_BIN="${JAVA_BIN:-java}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/tmp/cloudflared}"
BOT_DIR="${BOT_DIR:-/tmp/mc-bot}"
WORK="/tmp/mc-public"
ADDR="$WORK/addrs"
mkdir -p "$ADDR"

SERVER_LOG="$WORK/server.log"
PINGGY_LOG="$WORK/pinggy.log"
PINGGY_CUR="$WORK/pinggy-current.log"
CF_LOG="$WORK/cloudflared.log"
TUNNEL_PIDS=()
SERVER_PID=""
CLEANUP_DONE=0
STATUS_WRITTEN=0
ONLINE_PUBLISHED=0
LAST_KEY=""
LAST_PUBLISH=0
LAST_SUMMARY_KEY=""

# Keep the GitHub token in a private, non-exported variable so the Java server,
# ssh and cloudflared child processes never inherit it.
PUBLISH_TOKEN="${STATUS_TOKEN:-${GH_TOKEN:-${GITHUB_TOKEN:-}}}"
unset STATUS_TOKEN GH_TOKEN GITHUB_TOKEN

log() { echo "[public-server $(date -u +%H:%M:%S)] $*"; }

publish_status() {
    if [ -z "${PUBLISH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
        return 0
    fi
    local tmp auth
    tmp="$(mktemp -d)"
    cp "$WORK/address.json" "$WORK/address.txt" "$tmp/" 2>/dev/null || {
        rm -rf "$tmp"
        return 0
    }
    auth="$(printf 'x-access-token:%s' "$PUBLISH_TOKEN" | base64 -w 0)"
    if (
        cd "$tmp" || exit 1
        git init -q
        git checkout -q -b status
        git add address.json address.txt
        git -c user.name="github-actions[bot]" \
            -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
            commit -q -m "Update server status"
        timeout 25 git -c "http.extraheader=AUTHORIZATION: basic $auth" \
            push -q --force "https://github.com/${GITHUB_REPOSITORY}.git" status:status
    ); then
        log "Published status to the 'status' branch"
    else
        log "WARNING: could not publish to the 'status' branch"
    fi
    rm -rf "$tmp"
}

# write_and_publish <state> <java_addr> <web_url> <login_test_json>
write_and_publish() {
    STATE="$1" JAVA_ADDR="${2:-}" WEB_URL="${3:-}" LOGIN_TEST="${4:-}" \
        LOCAL_PING="${LOCAL_PING_RESULT:-}" JAVA_PING="${JAVA_PING_RESULT:-}" \
        WEB_HTTP="${WEB_HTTP_RESULT:-}" WEB_HTTPS_HTTP="${WEB_HTTPS_HTTP_RESULT:-}" \
        OUT_DIR="$WORK" python3 "$ROOT/scripts/write_status.py" || log "WARNING: could not write status files"
    STATUS_WRITTEN=1
    publish_status
}

update_summary() {
    if [ -z "${GITHUB_STEP_SUMMARY:-}" ]; then
        return 0
    fi
    {
        echo "## Eaglercraft 1.21.11 Server is online"
        echo ""
        echo "| What | Address |"
        echo "| --- | --- |"
        echo "| Minecraft Java 1.7 - 1.21.11 | \`${1}\` |"
        if [ -n "${2:-}" ]; then
            echo "| Browser HTTPS link | ${2}/ |"
        fi
        echo "| Browser raw HTTP link | http://${1}/ |"
        echo ""
        echo "Join with Java, then use \`/register <password> <password>\` and \`/login <password>\`."
        echo ""
        echo "Latest address: https://github.com/${GITHUB_REPOSITORY:-}/blob/status/address.txt"
        echo ""
        echo "Updated: \`$(date -u +%FT%TZ)\`"
    } >> "$GITHUB_STEP_SUMMARY"
}

cleanup() {
    if [ "$CLEANUP_DONE" = "1" ]; then
        return
    fi
    CLEANUP_DONE=1
    trap - EXIT INT TERM
    for pid in "${TUNNEL_PIDS[@]:-}"; do
        [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    done
    for pidfile in "$ADDR/ssh.pid" "$ADDR/cf.pid"; do
        if [ -f "$pidfile" ]; then
            kill "$(cat "$pidfile" 2>/dev/null)" 2>/dev/null || true
        fi
    done
    if [ -n "$SERVER_PID" ]; then
        kill -TERM -- "-$SERVER_PID" 2>/dev/null || kill "$SERVER_PID" 2>/dev/null || true
    fi
    if [ "$STATUS_WRITTEN" = "1" ]; then
        log "Server stopping; publishing offline status"
        write_and_publish offline "" "" ""
    fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

pinggy_loop() {
    while true; do
        rm -f "$ADDR/java" "$PINGGY_CUR"
        log "Opening Pinggy TCP tunnel to 127.0.0.1:25567..."
        ssh -T -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
            -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
            -o ConnectTimeout=20 -p 443 -R0:127.0.0.1:25567 tcp@free.pinggy.io \
            > "$PINGGY_CUR" 2>&1 &
        local ssh_pid=$!
        echo "$ssh_pid" > "$ADDR/ssh.pid"
        local addr="" i
        for i in $(seq 1 90); do
            addr="$(grep -oE 'tcp://[A-Za-z0-9._-]+:[0-9]+' "$PINGGY_CUR" 2>/dev/null | head -1 | sed 's#^tcp://##')"
            [ -n "$addr" ] && break
            kill -0 "$ssh_pid" 2>/dev/null || break
            sleep 1
        done
        cat "$PINGGY_CUR" >> "$PINGGY_LOG" 2>/dev/null || true
        if [ -n "$addr" ]; then
            printf '%s\n' "$addr" > "$ADDR/java.tmp" && mv "$ADDR/java.tmp" "$ADDR/java"
            log "Pinggy tunnel up at $addr"
        else
            log "Pinggy tunnel did not open; retrying. Last output:"
            tail -n 5 "$PINGGY_CUR" 2>/dev/null | sed 's/^/    /'
        fi
        wait "$ssh_pid" 2>/dev/null || true
        rm -f "$ADDR/java"
        log "Pinggy tunnel closed; reconnecting (new address)..."
        sleep 3
    done
}

cloudflared_loop() {
    while true; do
        rm -f "$ADDR/web"
        if [ ! -x "$CLOUDFLARED_BIN" ]; then
            sleep 30
            continue
        fi
        log "Opening Cloudflare quick tunnel (HTTPS) to 127.0.0.1:25567..."
        : > "$CF_LOG"
        "$CLOUDFLARED_BIN" tunnel --no-autoupdate --protocol http2 \
            --url "http://127.0.0.1:25567" > "$CF_LOG" 2>&1 &
        local cf_pid=$!
        echo "$cf_pid" > "$ADDR/cf.pid"
        local url="" i
        for i in $(seq 1 75); do
            url="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$CF_LOG" 2>/dev/null | head -1)"
            if [ -n "$url" ] && grep -q "Registered tunnel connection" "$CF_LOG" 2>/dev/null; then
                break
            fi
            url=""
            kill -0 "$cf_pid" 2>/dev/null || break
            sleep 1
        done
        if [ -n "$url" ]; then
            printf '%s\n' "$url" > "$ADDR/web.tmp" && mv "$ADDR/web.tmp" "$ADDR/web"
            log "Cloudflare HTTPS tunnel up at $url"
        else
            log "Cloudflare tunnel did not register; retrying."
        fi
        wait "$cf_pid" 2>/dev/null || true
        rm -f "$ADDR/web"
        log "Cloudflare tunnel closed; reconnecting (new address)..."
        sleep 3
    done
}

# Real Java Edition login test through the public address (needs the mineflayer bot).
run_login_test() {
    local java_addr="$1" host port
    LOGIN_TEST_RESULT=""
    if [ ! -f "$ROOT/scripts/login_test.js" ] || [ ! -d "$BOT_DIR/node_modules/mineflayer" ] || ! command -v node >/dev/null 2>&1; then
        return 0
    fi
    host="${java_addr%%:*}"
    port="${java_addr##*:}"
    LOGIN_TEST_RESULT="$(cd "$BOT_DIR" && NODE_PATH="$BOT_DIR/node_modules" timeout 55 node "$ROOT/scripts/login_test.js" "$host" "$port" 2>/dev/null | grep '^LOGIN_TEST_RESULT ' | tail -1 | sed 's/^LOGIN_TEST_RESULT //')"
    log "Public Java login test: ${LOGIN_TEST_RESULT:-no result}"
}

# ---------------------------------------------------------------- dependencies
if [ ! -f "$ROOT/limbo/server.jar" ]; then
    log "Downloading NanoLimbo 1.12.0..."
    curl -fsSL --retry 3 -o "$ROOT/limbo/server.jar" \
        "https://github.com/Nan1t/NanoLimbo/releases/download/v1.12.0/NanoLimbo.jar" || {
        log "ERROR: NanoLimbo download failed"
        exit 1
    }
fi

if [ ! -f "$ROOT/server/server.jar" ]; then
    log "Downloading Paper 1.21.11 (latest stable build)..."
    PAPER_URL="$(curl -fsSL -H 'User-Agent: eaglercraft-server-setup' \
        'https://fill.papermc.io/v3/projects/paper/versions/1.21.11/builds' | \
        python3 -c 'import json, sys; print(json.load(sys.stdin)[0]["downloads"]["server:default"]["url"])')" || {
        log "ERROR: could not get the Paper download URL"
        exit 1
    }
    curl -fsSL --retry 3 -o "$ROOT/server/server.jar" "$PAPER_URL" || {
        log "ERROR: Paper download failed"
        exit 1
    }
fi

if [ ! -x "$CLOUDFLARED_BIN" ]; then
    log "Downloading cloudflared..."
    if curl -fsSL --retry 3 -o "$CLOUDFLARED_BIN" \
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"; then
        chmod +x "$CLOUDFLARED_BIN"
    else
        log "WARNING: cloudflared download failed; HTTPS browser link will be skipped"
        rm -f "$CLOUDFLARED_BIN"
    fi
fi

# --------------------------------------------------------------- publish start
log "Publishing starting status (old addresses marked invalid)..."
write_and_publish starting "" "" ""

# ----------------------------------------------------------------- start stack
log "Starting Velocity + NanoLimbo + Paper..."
: > "$SERVER_LOG"
setsid bash "$ROOT/startup.sh" > "$SERVER_LOG" 2>&1 &
SERVER_PID=$!

ready=0
for _ in $(seq 1 480); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        break
    fi
    if grep -q 'For help, type "help"' "$SERVER_LOG" 2>/dev/null; then
        ready=1
        break
    fi
    sleep 1
done

if [ "$ready" != "1" ]; then
    log "ERROR: server did not become ready. Last log lines:"
    tail -n 100 "$SERVER_LOG" | sed 's/^/    /'
    exit 1
fi
log "Paper 1.21.11 is ready. Starting public tunnels..."

pinggy_loop &
TUNNEL_PIDS+=($!)
cloudflared_loop &
TUNNEL_PIDS+=($!)

# ------------------------------------------------------- monitor and publish
while true; do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        log "ERROR: server process exited. Last log lines:"
        tail -n 100 "$SERVER_LOG" | sed 's/^/    /'
        exit 1
    fi

    java_addr="$(cat "$ADDR/java" 2>/dev/null || true)"
    web_url="$(cat "$ADDR/web" 2>/dev/null || true)"
    key="$java_addr|$web_url"
    now="$(date +%s)"

    if [ -n "$java_addr" ] && { [ "$key" != "$LAST_KEY" ] || [ $((now - LAST_PUBLISH)) -ge 60 ]; }; then
        java_host="${java_addr%%:*}"
        java_port="${java_addr##*:}"

        if [ "$key" != "$LAST_KEY" ]; then
            LOCAL_PING_RESULT="$(python3 "$ROOT/scripts/mc_ping.py" 127.0.0.1 25567 6 || true)"
            JAVA_PING_RESULT="$(python3 "$ROOT/scripts/mc_ping.py" "$java_host" "$java_port" 10 || true)"
            WEB_HTTP_RESULT="$(curl -sS -m 12 -o /dev/null -w '%{http_code}' "http://${java_addr}/" 2>/dev/null || true)"
            WEB_HTTPS_HTTP_RESULT=""
            if [ -n "$web_url" ]; then
                WEB_HTTPS_HTTP_RESULT="$(curl -sS -m 20 -o /dev/null -w '%{http_code}' "${web_url}/" 2>/dev/null || true)"
            fi
            run_login_test "$java_addr"
        fi

        write_and_publish online "$java_addr" "$web_url" "$LOGIN_TEST_RESULT"

        if [ "$key" != "$LAST_SUMMARY_KEY" ]; then
            ONLINE_PUBLISHED=1
            update_summary "$java_addr" "$web_url"
            LAST_SUMMARY_KEY="$key"
            log "PUBLIC JAVA + EAGLER: $java_addr"
            log "PUBLIC BROWSER HTTPS: ${web_url:- (cloudflared not ready)}"
            log "Public Java ping: $JAVA_PING_RESULT"
            log "Raw HTTP check: ${WEB_HTTP_RESULT:-n/a}; HTTPS HTTP check: ${WEB_HTTPS_HTTP_RESULT:-n/a}"
        fi
        LAST_KEY="$key"
        LAST_PUBLISH="$now"
    fi

    sleep 5
done
