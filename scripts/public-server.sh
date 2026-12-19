#!/usr/bin/env bash
# Starts the Minecraft server stack, opens public tunnels and publishes the addresses.
# Used by .github/workflows/public-server.yml on GitHub Actions.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export JAVA_BIN="${JAVA_BIN:-java}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/tmp/cloudflared}"
WORK="/tmp/mc-public"
ADDR="$WORK/addrs"
mkdir -p "$ADDR"

SERVER_LOG="$WORK/server.log"
PINGGY_LOG="$WORK/pinggy.log"
PINGGY_CUR="$WORK/pinggy-current.log"
CF_LOG="$WORK/cloudflared.log"
TUNNEL_PIDS=()
SERVER_PID=""

log() { echo "[public-server $(date -u +%H:%M:%S)] $*"; }

cleanup() {
    for pid in "${TUNNEL_PIDS[@]:-}"; do
        [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    done
    if [ -n "$SERVER_PID" ]; then
        kill -TERM -- "-$SERVER_PID" 2>/dev/null || kill "$SERVER_PID" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

publish_status() {
    if [ -z "${GH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
        return 0
    fi
    local tmp
    tmp="$(mktemp -d)"
    cp "$WORK/address.json" "$WORK/address.txt" "$tmp/" 2>/dev/null || {
        rm -rf "$tmp"
        return 0
    }
    local auth
    auth="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w 0)"
    if (
        cd "$tmp" || exit 1
        git init -q
        git checkout -q -b status
        git add address.json address.txt
        git -c user.name="github-actions[bot]" \
            -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
            commit -q -m "Update server address"
        git -c "http.extraheader=AUTHORIZATION: basic $auth" \
            push -q --force "https://github.com/${GITHUB_REPOSITORY}.git" status:status
    ); then
        log "Published address.json and address.txt to the 'status' branch"
    else
        log "WARNING: could not publish to the 'status' branch"
    fi
    rm -rf "$tmp"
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
        echo "| Minecraft Java 1.7 - 1.21.11 | \`${JAVA_ADDR}\` |"
        if [ -n "${WEB_URL:-}" ]; then
            echo "| Browser HTTPS link | ${WEB_URL}/ |"
        fi
        echo "| Browser raw HTTP link | http://${JAVA_ADDR}/ |"
        echo ""
        echo "Join with Java, then use \`/register <password> <password>\` and \`/login <password>\`."
        echo ""
        echo "Updated: \`$(date -u +%FT%TZ)\`"
    } >> "$GITHUB_STEP_SUMMARY"
}

pinggy_loop() {
    while true; do
        rm -f "$ADDR/java" "$PINGGY_CUR"
        log "Opening Pinggy TCP tunnel to 127.0.0.1:25567..."
        ssh -T -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
            -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
            -o ConnectTimeout=20 -p 443 -R0:127.0.0.1:25567 tcp@free.pinggy.io \
            > "$PINGGY_CUR" 2>&1 &
        local ssh_pid=$!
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
LAST_KEY=""
LAST_PUBLISH=0
LAST_SUMMARY_KEY=""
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
        local_ping="$(python3 "$ROOT/scripts/mc_ping.py" 127.0.0.1 25567 6 || true)"
        java_host="${java_addr%%:*}"
        java_port="${java_addr##*:}"
        public_ping="$(python3 "$ROOT/scripts/mc_ping.py" "$java_host" "$java_port" 10 || true)"
        web_http="$(curl -sS -m 12 -o /dev/null -w '%{http_code}' "http://${java_addr}/" 2>/dev/null || true)"
        web_https_http=""
        if [ -n "$web_url" ]; then
            web_https_http="$(curl -sS -m 15 -o /dev/null -w '%{http_code}' "${web_url}/" 2>/dev/null || true)"
        fi

        export JAVA_ADDR="$java_addr"
        export WEB_URL="$web_url"
        export LOCAL_PING="$local_ping"
        export JAVA_PING="$public_ping"
        export WEB_HTTP="$web_http"
        export WEB_HTTPS_HTTP="$web_https_http"
        export OUT_DIR="$WORK"
        python3 "$ROOT/scripts/write_status.py" || log "WARNING: could not write status files"
        publish_status

        if [ "$key" != "$LAST_SUMMARY_KEY" ]; then
            update_summary
            LAST_SUMMARY_KEY="$key"
            log "PUBLIC JAVA + EAGLER: $java_addr"
            log "PUBLIC BROWSER HTTPS: ${web_url:- (cloudflared not ready)}"
            log "Public Java ping: $public_ping"
            log "Raw HTTP check: ${web_http:-n/a}; HTTPS HTTP check: ${web_https_http:-n/a}"
        fi
        LAST_KEY="$key"
        LAST_PUBLISH="$now"
    fi

    sleep 5
done
