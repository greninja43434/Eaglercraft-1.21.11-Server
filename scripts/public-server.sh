#!/usr/bin/env bash
# Starts the Minecraft server stack, opens public tunnels, runs the control panel
# and publishes the live join addresses to the "status" branch.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export JAVA_BIN="${JAVA_BIN:-java}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/tmp/cloudflared}"
BOT_DIR="${BOT_DIR:-/tmp/mc-bot}"
WORK="/tmp/mc-public"
ADDR="$WORK/addrs"
PLAYIT_BIN="/tmp/playit-agent"
PLAYIT_SECRET_FILE="$WORK/playit.secret"
STORE_DIR="$WORK/panel-store"
mkdir -p "$ADDR" "$STORE_DIR/files"

SERVER_LOG="$WORK/server.log"
PINGGY_LOG="$WORK/pinggy.log"
PINGGY_CUR="$WORK/pinggy-current.log"
CF_LOG="$WORK/cloudflared.log"
TUNNEL_PIDS=()
SERVER_PID=""
PANEL_PID=""
CLEANUP_DONE=0
STATUS_WRITTEN=0
ONLINE_PUBLISHED=0
LAST_KEY=""
LOGIN_KEY=""
BOT_INSTALL_PID=""
LAST_CHECK=0
NEED_LOGIN_RETRY=0
LAST_PUBLISH=0
LAST_SUMMARY_KEY=""
LAST_BACKUP_SIG=""
PANEL_URL_RESULT=""
START_TS="$(date +%s)"
# Stop cleanly before GitHub's 6-hour job limit (21600 s) and start a new run.
MAX_RUNTIME="${MAX_RUNTIME:-20400}"
RESTART_AFTER_STOP=0
CLEAN_STOP=0
WORLD_BACKUP_INTERVAL="${WORLD_BACKUP_INTERVAL:-300}"
LAST_WORLD_BACKUP="$START_TS"
LAST_WORLD_HASH=""

# Keep the GitHub token in a private, non-exported variable so the Java server,
# ssh, cloudflared and panel child processes never inherit it.
PUBLISH_TOKEN="${STATUS_TOKEN:-${GH_TOKEN:-${GITHUB_TOKEN:-}}}"
unset STATUS_TOKEN GH_TOKEN GITHUB_TOKEN
PANEL_ADMIN_PASSWORD_VALUE="${PANEL_ADMIN_PASSWORD:-}"
unset PANEL_ADMIN_PASSWORD
PLAYIT_KEY_VALUE="${PLAYIT_SECRET_KEY:-}"
unset PLAYIT_SECRET_KEY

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
        PANEL_URL="${PANEL_URL_RESULT:-}" \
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
            echo "| Browser link | ${2}/ |"
        fi
        if [ -n "${3:-}" ]; then
            echo "| Control panel | ${3}/ |"
        fi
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
    for pidfile in "$ADDR"/*.pid; do
        [ -f "$pidfile" ] && kill "$(cat "$pidfile" 2>/dev/null)" 2>/dev/null || true
    done
    if [ -n "$PANEL_PID" ]; then
        kill "$PANEL_PID" 2>/dev/null || true
    fi
    rm -f "$PLAYIT_SECRET_FILE" 2>/dev/null || true
    if [ -f "$WORK/world-reset.requested" ]; then
        rm -f "$WORK/world-reset.requested"
        reset_world_backup
    fi
    if [ -n "$SERVER_PID" ]; then
        kill -TERM -- "-$SERVER_PID" 2>/dev/null || kill "$SERVER_PID" 2>/dev/null || true
        if [ "$CLEAN_STOP" = "1" ]; then
            # Wait for Paper to stop and flush the world, then save it.
            for _ in $(seq 1 40); do
                kill -0 -- "-$SERVER_PID" 2>/dev/null || break
                sleep 1
            done
            log "Saving the world after clean stop"
            save_world 0
        fi
    fi
    if [ "$STATUS_WRITTEN" = "1" ]; then
        PANEL_URL_RESULT=""
        log "Server stopping; publishing offline status"
        write_and_publish offline "" "" ""
    fi
    if [ "$RESTART_AFTER_STOP" = "1" ] && [ $(( $(date +%s) - START_TS )) -ge 180 ] \
        && [ -n "${PUBLISH_TOKEN:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
        log "Asking GitHub to start the next server run now"
        if ! curl -fsS -m 15 -o /dev/null -X POST \
            -H "Authorization: Bearer $PUBLISH_TOKEN" \
            -H "Accept: application/vnd.github+json" \
            -H "X-GitHub-Api-Version: 2022-11-28" \
            "https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/workflows/public-server.yml/dispatches" \
            -d '{"ref":"main"}'; then
            log "WARNING: could not request the next run; the watchdog will start it within 5 minutes"
        fi
    fi
}
trap cleanup EXIT
trap 'CLEAN_STOP=1; exit 143' TERM
trap 'CLEAN_STOP=1; exit 130' INT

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

# cloudflared_loop <name> <port> <addr_file> <log_file> <pid_file>
cloudflared_loop() {
    local name="$1" port="$2" addr_file="$3" log_file="$4" pid_file="$5"
    while true; do
        rm -f "$addr_file"
        if [ ! -x "$CLOUDFLARED_BIN" ]; then
            sleep 30
            continue
        fi
        log "Opening Cloudflare quick tunnel ($name, HTTPS) to 127.0.0.1:$port..."
        : > "$log_file"
        "$CLOUDFLARED_BIN" tunnel --no-autoupdate --protocol http2 \
            --url "http://127.0.0.1:$port" > "$log_file" 2>&1 &
        local cf_pid=$!
        echo "$cf_pid" > "$pid_file"
        local url="" i
        for i in $(seq 1 75); do
            url="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$log_file" 2>/dev/null | head -1)"
            if [ -n "$url" ] && grep -q "Registered tunnel connection" "$log_file" 2>/dev/null; then
                break
            fi
            url=""
            kill -0 "$cf_pid" 2>/dev/null || break
            sleep 1
        done
        if [ -n "$url" ]; then
            printf '%s\n' "$url" > "${addr_file}.tmp" && mv "${addr_file}.tmp" "$addr_file"
            log "Cloudflare $name tunnel up at $url"
        else
            log "Cloudflare $name tunnel did not register; retrying."
        fi
        wait "$cf_pid" 2>/dev/null || true
        rm -f "$addr_file"
        log "Cloudflare $name tunnel closed; reconnecting (new address)..."
        sleep 3
    done
}

# Optional fixed playit.gg address (needs the PLAYIT_SECRET_KEY repository secret).
# The free playit Minecraft Java tunnel to 127.0.0.1:25567 carries Minecraft
# Java TCP only; playit resets plain HTTP/WebSocket. The browser keeps the
# Cloudflare HTTPS link. Pinggy stays on as fallback.
playit_loop() {
    local key="$1"
    [ -n "$key" ] || return 0
    if [ ! -x "$PLAYIT_BIN" ]; then
        log "Downloading the playit.gg agent..."
        if ! curl -fsSL --retry 3 -o "$PLAYIT_BIN" \
            "https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playit-linux-amd64"; then
            log "WARNING: playit.gg agent download failed; keeping Pinggy and Cloudflare"
            rm -f "$PLAYIT_BIN"
            return 0
        fi
        chmod +x "$PLAYIT_BIN"
    fi
    (umask 077; printf '%s' "$key" > "$PLAYIT_SECRET_FILE")
    local addr="" last_addr="" last_try="" warned=0 agent_pid="" misses=0
    log "Starting the playit.gg agent so the dashboard can see it online..."
    while true; do
        # Keep the agent running first. The playit.gg wizard needs the agent
        # online before it lets a person add the tunnel.
        if [ -z "$agent_pid" ] || ! kill -0 "$agent_pid" 2>/dev/null; then
            if [ -n "$agent_pid" ]; then
                log "playit.gg agent stopped; restarting it"
            fi
            sleep 3
            rm -f "$WORK/playit.sock"
            "$PLAYIT_BIN" --ipc socket --socket-path "$WORK/playit.sock" \
                --secret-path "$PLAYIT_SECRET_FILE" >> "$WORK/playit.log" 2>&1 &
            agent_pid=$!
            echo "$agent_pid" > "$ADDR/playit-agent.pid"
        fi
        PLAYIT_KEY="$key" python3 "$ROOT/scripts/playit.py" > "$WORK/playit.addr" 2> "$WORK/playit.try.log" || true
        addr="$(tail -1 "$WORK/playit.addr" 2>/dev/null || true)"
        local try_out
        try_out="$(cat "$WORK/playit.try.log" 2>/dev/null || true)"
        if [ -n "$try_out" ] && [ "$try_out" != "$last_try" ]; then
            printf '%s\n' "$try_out" >> "$WORK/playit.log"
            last_try="$try_out"
        fi
        if [ -n "$addr" ]; then
            misses=0
            if [ "$addr" != "$last_addr" ]; then
                log "playit.gg tunnel ready at $addr"
                last_addr="$addr"
                printf '%s\n' "$addr" > "$ADDR/playit.tmp" && mv "$ADDR/playit.tmp" "$ADDR/playit"
            fi
        else
            if [ -n "$last_addr" ]; then
                misses=$((misses + 1))
                if [ "$misses" -ge 4 ]; then
                    log "playit.gg tunnel is gone; falling back to Pinggy for the Java address"
                    rm -f "$ADDR/playit"
                    last_addr=""
                    misses=0
                fi
            fi
            if [ "$warned" = "0" ]; then
                log "WARNING: playit.gg tunnel not ready yet; keeping Pinggy and Cloudflare. Last output:"
                printf '%s\n' "$try_out" | tail -n 5 | sed 's/^/    /' | while IFS= read -r line; do log "$line"; done
                warned=1
            fi
        fi
        sleep 15
    done
}

restore_world() {
    local tmp="$WORK/world-restore"
    rm -rf "$tmp"
    if ! timeout 90 git clone -q --depth 1 --branch world-data "https://github.com/${GITHUB_REPOSITORY}.git" "$tmp" 2>/dev/null; then
        log "No saved world yet; starting with a new world"
        return 0
    fi
    if [ -f "$tmp/world-data.tar.gz" ]; then
        if python3 "$ROOT/scripts/world_store.py" restore "$ROOT/server" "$tmp/world-data.tar.gz"; then
            log "Restored the saved world from the 'world-data' branch"
        else
            log "WARNING: could not restore the saved world"
        fi
    fi
    rm -rf "$tmp"
}

# Required files that must exist before Paper or Purpur can start. A saved
# deletion can remove them (for example eula.txt), so check them at boot.
prepare_server_files() {
    mkdir -p "$ROOT/server"
    if [ ! -f "$ROOT/server/eula.txt" ] || ! grep -qi '^eula=true' "$ROOT/server/eula.txt"; then
        printf 'eula=true\n' > "$ROOT/server/eula.txt"
        log "Set eula=true in server/eula.txt"
    fi
    if [ ! -f "$ROOT/server/spigot.yml" ]; then
        if git -C "$ROOT" show HEAD:server/spigot.yml > "$ROOT/server/spigot.yml" 2>/dev/null; then
            log "Restored server/spigot.yml from the repository"
        else
            printf 'settings:\n  bungeecord: true\n' > "$ROOT/server/spigot.yml"
            log "Created server/spigot.yml with bungeecord: true"
        fi
    fi
}

rcon_cmd() {
    python3 "$ROOT/scripts/rcon_cmd.py" 127.0.0.1 25575 "$RCON_PASSWORD" "$1" 2>/dev/null
}

publish_world() {
    local tar="$1"
    if [ -z "${PUBLISH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
        return 1
    fi
    local tmp auth
    tmp="$(mktemp -d)"
    cp "$tar" "$tmp/world-data.tar.gz"
    auth="$(printf 'x-access-token:%s' "$PUBLISH_TOKEN" | base64 -w 0)"
    if (
        cd "$tmp" || exit 1
        git init -q
        git checkout -q -b world-data
        git add world-data.tar.gz
        git -c user.name="github-actions[bot]" \
            -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
            commit -q -m "Save world $(date -u +%FT%TZ)"
        timeout 120 git -c "http.extraheader=AUTHORIZATION: basic $auth" \
            push -q --force "https://github.com/${GITHUB_REPOSITORY}.git" world-data:world-data
    ); then
        log "Saved the world to the 'world-data' branch"
        rm -rf "$tmp"
        return 0
    fi
    log "WARNING: could not save the world to the 'world-data' branch"
    rm -rf "$tmp"
    return 1
}

# save_world <flush:1|0>  (flush=1 asks Paper to write all chunks first)
save_world() {
    local flush="${1:-0}" tmp tar hash
    if [ "$flush" = "1" ]; then
        rcon_cmd "save-off" >/dev/null || true
        rcon_cmd "save-all flush" >/dev/null || true
        sleep 1
    fi
    tmp="$(mktemp -d)"
    tar="$tmp/world-data.tar.gz"
    if python3 "$ROOT/scripts/world_store.py" backup "$ROOT/server" "$tar"; then
        hash="$(sha256sum "$tar" | awk '{print $1}')"
        if [ "$hash" != "$LAST_WORLD_HASH" ]; then
            if publish_world "$tar"; then
                LAST_WORLD_HASH="$hash"
            fi
        fi
    else
        log "WARNING: could not make a world backup"
    fi
    rm -rf "$tmp"
    if [ "$flush" = "1" ]; then
        rcon_cmd "save-on" >/dev/null || true
    fi
}

# Replace the saved world with a reset marker after a version change deletes
# the world folders, so the old world does not come back on the next run.
reset_world_backup() {
    local tmp tar
    tmp="$(mktemp -d)"
    tar="$tmp/world-data.tar.gz"
    if python3 "$ROOT/scripts/world_store.py" clear "$tar"; then
        if publish_world "$tar"; then
            LAST_WORLD_HASH=""
            log "Cleared the saved world so old worlds are not restored after the version change"
        fi
    else
        log "WARNING: could not make the world reset backup"
    fi
    rm -rf "$tmp"
}

restore_panel_data() {
    local tmp="$WORK/panel-restore"
    rm -rf "$tmp"
    if ! timeout 30 git clone -q --depth 1 --branch panel-data "https://github.com/${GITHUB_REPOSITORY}.git" "$tmp" 2>/dev/null; then
        log "No panel-data branch yet; starting with fresh panel data"
        return 0
    fi
    if [ -f "$tmp/panel-data.tar.gz" ]; then
        if python3 "$ROOT/scripts/panel_store.py" restore "$ROOT" "$STORE_DIR" "$tmp/panel-data.tar.gz"; then
            log "Restored panel accounts, saved files and nLogin accounts from the panel-data branch"
        else
            log "WARNING: could not restore panel data"
        fi
    fi
    rm -rf "$tmp"
}

publish_panel_backup() {
    if [ -z "${PUBLISH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
        return 0
    fi
    local nlogin="$ROOT/velocity/plugins/nlogin/nlogin.db"
    local sig tmp auth
    sig="$(cat "$STORE_DIR/revision" 2>/dev/null || echo 0)-$(stat -c '%Y-%s' "$nlogin" 2>/dev/null || echo none)"
    if [ "$sig" = "$LAST_BACKUP_SIG" ]; then
        return 0
    fi
    LAST_BACKUP_SIG="$sig"
    tmp="$(mktemp -d)"
    if ! python3 "$ROOT/scripts/panel_store.py" backup "$STORE_DIR" "$nlogin" "$tmp/panel-data.tar.gz"; then
        log "WARNING: could not build panel data backup"
        rm -rf "$tmp"
        return 0
    fi
    auth="$(printf 'x-access-token:%s' "$PUBLISH_TOKEN" | base64 -w 0)"
    if (
        cd "$tmp" || exit 1
        git init -q
        git checkout -q -b panel-data
        git add panel-data.tar.gz
        git -c user.name="github-actions[bot]" \
            -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
            commit -q -m "Save panel data"
        timeout 40 git -c "http.extraheader=AUTHORIZATION: basic $auth" \
            push -q --force "https://github.com/${GITHUB_REPOSITORY}.git" panel-data:panel-data
    ); then
        log "Saved panel accounts, files and nLogin database to the 'panel-data' branch"
    else
        log "WARNING: could not save panel data to the 'panel-data' branch"
    fi
    rm -rf "$tmp"
}

run_login_test() {
    local java_addr="$1" host port
    LOGIN_TEST_RESULT=""
    # The login bot installs in the background during startup.
    if [ -n "$BOT_INSTALL_PID" ]; then
        wait "$BOT_INSTALL_PID" 2>/dev/null || true
        BOT_INSTALL_PID=""
    fi
    if [ ! -f "$ROOT/scripts/login_test.js" ] || [ ! -d "$BOT_DIR/node_modules/mineflayer" ] || ! command -v node >/dev/null 2>&1; then
        return 0
    fi
    host="${java_addr%%:*}"
    port="${java_addr##*:}"
    LOGIN_TEST_RESULT="$(cd "$BOT_DIR" && NODE_PATH="$BOT_DIR/node_modules" timeout 55 node "$ROOT/scripts/login_test.js" "$host" "$port" 2>/dev/null | grep '^LOGIN_TEST_RESULT ' | tail -1 | sed 's/^LOGIN_TEST_RESULT //')"
    log "Public Java login test: ${LOGIN_TEST_RESULT:-no result}"
}

# ---------------------------------------------------------------- dependencies
# Downloads run in the background while the panel data and world restore, so
# they do not add time to a restart.
prepare_downloads() {
    if [ ! -f "$ROOT/limbo/server.jar" ]; then
        log "Downloading NanoLimbo 1.12.0..."
        curl -fsSL --retry 3 -o "$ROOT/limbo/server.jar" \
            "https://github.com/Nan1t/NanoLimbo/releases/download/v1.12.0/NanoLimbo.jar" || {
            log "ERROR: NanoLimbo download failed"
            return 1
        }
    fi

    log "Preparing the selected server software..."
    local sv_out
    if ! sv_out="$(python3 "$ROOT/scripts/server_version.py" ensure "$ROOT/server" \
        "$STORE_DIR/server-selection.json" "$WORK/server-jar.json" 2>&1)"; then
        log "ERROR: server software download failed"
        printf '%s\n' "$sv_out" | tail -n 5 | sed 's/^/    /'
        return 1
    fi
    printf '%s\n' "$sv_out" | while IFS= read -r line; do log "$line"; done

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

    if [ -n "${PLAYIT_KEY_VALUE:-}" ] && [ ! -x "$PLAYIT_BIN" ]; then
        log "Downloading the playit.gg agent..."
        if curl -fsSL --retry 3 -o "$PLAYIT_BIN" \
            "https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playit-linux-amd64"; then
            chmod +x "$PLAYIT_BIN"
        else
            rm -f "$PLAYIT_BIN"
        fi
    fi
    return 0
}

if [ ! -d "$BOT_DIR/node_modules/mineflayer" ] && command -v npm >/dev/null 2>&1; then
    (
        mkdir -p "$BOT_DIR" && cd "$BOT_DIR" || exit 0
        npm init -y >/dev/null 2>&1
        timeout 240 npm install mineflayer@4.39.1 --no-audit --no-fund >/dev/null 2>&1
        log "Java login test bot install finished"
    ) &
    BOT_INSTALL_PID=$!
fi

# Restore panel data first so the saved server version selection is known
# before the server jar download starts. World restore runs while downloads
# finish in the background.
if [ -n "${GITHUB_REPOSITORY:-}" ]; then
    restore_panel_data
else
    log "GITHUB_REPOSITORY is not set; skipping panel data restore"
fi

prepare_downloads &
DEPS_PID=$!

if [ -n "${GITHUB_REPOSITORY:-}" ]; then
    restore_world
fi

if ! wait "$DEPS_PID"; then
    log "ERROR: dependency download failed"
    exit 1
fi

prepare_server_files

# ------------------------------------------------------- enable Paper RCON (local only)
RCON_PASSWORD="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)"
sed -i -e 's/^enable-rcon=.*/enable-rcon=true/' -e 's/^rcon.port=.*/rcon.port=25575/' \
    -e "s/^rcon.password=.*/rcon.password=${RCON_PASSWORD}/" "$ROOT/server/server.properties"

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
    if grep -q 'For help, type "help"' "$WORK/paper.log" "$SERVER_LOG" 2>/dev/null; then
        ready=1
        break
    fi
    sleep 1
done

if [ "$ready" != "1" ]; then
    log "ERROR: server did not become ready. Last log lines:"
    tail -n 60 "$SERVER_LOG" "$WORK/paper.log" "$WORK/velocity.log" "$WORK/limbo.log" 2>/dev/null | sed 's/^/    /'
    exit 1
fi

log "Starting control panel on http://127.0.0.1:8080 ..."
PANEL_PORT=8080 PANEL_ROOT="$ROOT" PANEL_STORE_DIR="$STORE_DIR" \
    PANEL_ADDRESS_FILE="$WORK/address.json" PANEL_SERVER_LOG="$SERVER_LOG" \
    PANEL_WORK_DIR="$WORK" \
    PANEL_PAPER_XMX="${PAPER_XMX:-10G}" PANEL_VELOCITY_XMX="${VELOCITY_XMX:-1G}" PANEL_LIMBO_XMX="${LIMBO_XMX:-512M}" \
    PANEL_RCON_HOST=127.0.0.1 PANEL_RCON_PORT=25575 PANEL_RCON_PASSWORD="$RCON_PASSWORD" \
    PANEL_ADMIN_PASSWORD="$PANEL_ADMIN_PASSWORD_VALUE" \
    python3 "$ROOT/scripts/panel.py" > "$WORK/panel.log" 2>&1 &
PANEL_PID=$!
sleep 1
if kill -0 "$PANEL_PID" 2>/dev/null; then
    log "Control panel is running (pid $PANEL_PID)"
else
    log "WARNING: control panel did not start. Last output:"
    tail -n 20 "$WORK/panel.log" | sed 's/^/    /'
fi

log "Survival server is ready. Starting public tunnels..."
pinggy_loop &
TUNNEL_PIDS+=($!)
cloudflared_loop web 25567 "$ADDR/web" "$CF_LOG" "$ADDR/cf.pid" &
TUNNEL_PIDS+=($!)
cloudflared_loop panel 8080 "$ADDR/panel" "$WORK/cloudflared-panel.log" "$ADDR/cf-panel.pid" &
TUNNEL_PIDS+=($!)
if [ -n "${PLAYIT_KEY_VALUE:-}" ]; then
    log "playit.gg secret found; starting the playit.gg tunnel loop"
    playit_loop "$PLAYIT_KEY_VALUE" &
    TUNNEL_PIDS+=($!)
fi

# ------------------------------------------------------- monitor and publish
while true; do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        log "ERROR: server process exited. Last log lines:"
        tail -n 80 "$SERVER_LOG" "$WORK/paper.log" "$WORK/velocity.log" "$WORK/limbo.log" 2>/dev/null | sed 's/^/    /'
        RESTART_AFTER_STOP=1
        exit 1
    fi

    if [ $(( $(date +%s) - START_TS )) -ge "$MAX_RUNTIME" ]; then
        log "Clean restart: stopping before the GitHub 6-hour job limit"
        CLEAN_STOP=1
        RESTART_AFTER_STOP=1
        exit 0
    fi

    publish_panel_backup

    java_addr="$(cat "$ADDR/java" 2>/dev/null || true)"
    web_url="$(cat "$ADDR/web" 2>/dev/null || true)"
    panel_url="$(cat "$ADDR/panel" 2>/dev/null || true)"
    playit_addr="$(cat "$ADDR/playit" 2>/dev/null || true)"
    if [ -n "$playit_addr" ]; then
        # Free playit Minecraft Java tunnels carry Minecraft TCP only: playit
        # resets plain HTTP/WebSocket requests. Use it for the fixed Java
        # address, and keep the Cloudflare HTTPS link for the browser.
        java_addr="$playit_addr"
    fi
    PANEL_URL_RESULT="$panel_url"
    key="$java_addr|$web_url|$panel_url"
    now="$(date +%s)"

    if [ -f "$WORK/world-reset.requested" ]; then
        rm -f "$WORK/world-reset.requested"
        reset_world_backup
    fi

    if [ $((now - LAST_WORLD_BACKUP)) -ge "$WORLD_BACKUP_INTERVAL" ]; then
        save_world 1
        LAST_WORLD_BACKUP="$(date +%s)"
    fi

    if [ -n "$java_addr" ] && { [ "$key" != "$LAST_KEY" ] || [ $((now - LAST_PUBLISH)) -ge 60 ]; }; then
        java_host="${java_addr%%:*}"
        java_port="${java_addr##*:}"

        # Run the public checks when the address changes, every 5 minutes,
        # and again every 90 seconds while the Java login test has not passed.
        checks_due=0
        if [ "$key" != "$LAST_KEY" ] || [ $((now - LAST_CHECK)) -ge 300 ]; then
            checks_due=1
        fi
        if [ "$NEED_LOGIN_RETRY" = "1" ] && [ $((now - LAST_PUBLISH)) -ge 90 ]; then
            checks_due=1
        fi
        if [ "$checks_due" = "1" ]; then
            LOCAL_PING_RESULT="$(python3 "$ROOT/scripts/mc_ping.py" 127.0.0.1 25567 6 || true)"
            JAVA_PING_RESULT="$(python3 "$ROOT/scripts/mc_ping.py" "$java_host" "$java_port" 10 || true)"
            WEB_HTTP_RESULT="$(curl -sS -m 12 -o /dev/null -w '%{http_code}' "${web_url:-http://${java_addr}}/" 2>/dev/null || true)"
            WEB_HTTPS_HTTP_RESULT="$WEB_HTTP_RESULT"
            if [ -n "$web_url" ]; then
                WEB_HTTPS_HTTP_RESULT="$(curl -sS -m 20 -o /dev/null -w '%{http_code}' "${web_url}/" 2>/dev/null || true)"
            fi
            if [ "$java_addr" != "$LOGIN_KEY" ] || [ "$NEED_LOGIN_RETRY" = "1" ]; then
                run_login_test "$java_addr"
                LOGIN_KEY="$java_addr"
                NEED_LOGIN_RETRY=0
                case "$LOGIN_TEST_RESULT" in
                    *'"joined":true'*|*'"joined": true'*) ;;
                    *) NEED_LOGIN_RETRY=1 ;;
                esac
            fi
            LAST_CHECK="$now"
        fi

        write_and_publish online "$java_addr" "$web_url" "$LOGIN_TEST_RESULT"

        if [ "$key" != "$LAST_SUMMARY_KEY" ]; then
            ONLINE_PUBLISHED=1
            update_summary "$java_addr" "$web_url" "$panel_url"
            LAST_SUMMARY_KEY="$key"
            log "PUBLIC JAVA + EAGLER: $java_addr"
            log "PUBLIC BROWSER HTTPS: ${web_url:- (cloudflared not ready)}"
            log "PUBLIC CONTROL PANEL: ${panel_url:- (cloudflared panel tunnel not ready)}"
            log "Public Java ping: $JAVA_PING_RESULT"
            log "Raw HTTP check: ${WEB_HTTP_RESULT:-n/a}; HTTPS HTTP check: ${WEB_HTTPS_HTTP_RESULT:-n/a}"
        fi
        LAST_KEY="$key"
        LAST_PUBLISH="$now"
    fi

    sleep 5
done
