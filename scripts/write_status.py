#!/usr/bin/env python3
"""Write address.json and address.txt for the public server status branch."""
import datetime
import json
import os
import platform


def load_json(value):
    try:
        return json.loads(value) if value else None
    except Exception:  # noqa: BLE001
        return None


def mem_gb():
    try:
        with open("/proc/meminfo", encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("MemTotal:"):
                    return round(int(line.split()[1]) / 1024 / 1024, 1)
    except OSError:
        pass
    return None


def cpu_model():
    try:
        with open("/proc/cpuinfo", encoding="utf-8") as handle:
            for line in handle:
                if line.lower().startswith("model name"):
                    return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or "unknown"


state = (os.environ.get("STATE", "online").strip() or "online").lower()
java_addr = os.environ.get("JAVA_ADDR", "").strip()
web_url = os.environ.get("WEB_URL", "").strip().rstrip("/")
panel_url = os.environ.get("PANEL_URL", "").strip().rstrip("/")
online = state == "online" and bool(java_addr)
if not online:
    java_addr = ""
    web_url = ""
    panel_url = ""

raw_url = f"{web_url}/" if web_url else (f"http://{java_addr}/" if java_addr else "")
checks = None
if online:
    checks = {
        "public_java_ping": load_json(os.environ.get("JAVA_PING", "")),
        "public_java_login_test": load_json(os.environ.get("LOGIN_TEST", "")),
        "local_java_ping": load_json(os.environ.get("LOCAL_PING", "")),
        "raw_http_status": os.environ.get("WEB_HTTP", "").strip() or None,
        "https_http_status": os.environ.get("WEB_HTTPS_HTTP", "").strip() or None,
    }

now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()
status = {
    "state": "online" if online else state,
    "online": online,
    "updated_at": now,
    "java_address": java_addr,
    "web_url": f"{web_url}/" if web_url else "",
    "panel_url": f"{panel_url}/" if panel_url else "",
    "raw_url": raw_url,
    "how_to_join": {
        "java": (
            f"In Minecraft Java Edition (1.7 to 1.21.11), add a server with address {java_addr}. "
            "Then run /register <password> <password> and /login <password>."
            if java_addr
            else ""
        ),
        "browser_https": f"{web_url}/ (click JS or WASM)" if web_url else "",
        "browser_http": raw_url,
    },
    "checks": checks,
    "server": {
        "name": "Eaglercraft 1.21.11 Server",
        "proxy": "Velocity 3.5.0 with EaglerXServer and nLogin",
        "java_versions": "1.7 to 1.21.11 (ViaVersion, ViaBackwards, ViaRewind)",
        "backend": "Paper 1.21.11 with TuffX, TuffXPlus, TAB, ProtocolLib",
        "auth_limbo": "NanoLimbo 1.12.0",
        "max_players": 500,
        "world": "Saved automatically every 5 minutes and on clean stop to the 'world-data' branch, and restored on the next run.",
    },
    "runner": {
        "host": os.environ.get("RUNNER_NAME", platform.node()),
        "os": platform.platform(),
        "cpu_model": cpu_model(),
        "vcpu": os.cpu_count(),
        "memory_gb": mem_gb(),
        "disk": "14 GB SSD (GitHub-hosted ubuntu-latest runner)",
        "java_heap_paper": "-Xms4G -Xmx10G",
        "java_heap_velocity": "-Xms256M -Xmx1G",
        "java_heap_limbo": "-Xms128M -Xmx512M",
        "network": "GitHub Actions runner; playit.gg fixed Java tunnel with Pinggy TCP fallback; Cloudflare quick tunnel",
    },
    "run_url": os.environ.get("RUN_URL", ""),
    "note": (
        "This file updates every minute on the 'status' branch. "
        "The Java address is fixed while the playit.gg tunnel is active. The browser link uses a Cloudflare quick tunnel. "
        "GitHub Actions stops each job after about 6 hours; the next run starts a new server with the saved world "
        "from the 'world-data' branch (saved every 5 minutes and on clean stop)."
    ),
}

os.makedirs(os.environ.get("OUT_DIR", "/tmp/mc-public"), exist_ok=True)
out_dir = os.environ.get("OUT_DIR", "/tmp/mc-public")
with open(os.path.join(out_dir, "address.json"), "w", encoding="utf-8") as handle:
    json.dump(status, handle, indent=2)
    handle.write("\n")

repo_url = f"https://github.com/{os.environ.get('GITHUB_REPOSITORY', '')}"
lines = ["Eaglercraft 1.21.11 Server - status", f"Updated (UTC): {now}", f"State: {(status['state']).upper()}", ""]
if online:
    lines += [
        f"Minecraft Java address: {java_addr}",
        f"Browser URL: {web_url + '/' if web_url else 'not ready yet'}",
        f"Control panel: {panel_url + '/' if panel_url else 'not ready yet'}",
        "",
        "How to join (Java 1.7 - 1.21.11):",
        f"  1. Add server {java_addr} in Minecraft.",
        "  2. Join, then use /register <password> <password> and /login <password>.",
        "",
        "Browser: open the browser URL, click WASM or JS, wait for the game to load,",
        "then join the server shown in the list (the page points at the same host).",
        "",
        "Checks:",
        f"  Public Java ping: {json.dumps(checks['public_java_ping'])}",
        f"  Public Java login test: {json.dumps(checks['public_java_login_test'])}",
        f"  Raw HTTP status: {checks['raw_http_status'] or 'n/a'}; HTTPS HTTP status: {checks['https_http_status'] or 'n/a'}",
    ]
else:
    if state == "starting":
        lines += [
            "The server is STARTING on GitHub Actions. The old address is no longer valid.",
            "Wait about 1 to 2 minutes, then reload this file to get the new address.",
        ]
    else:
        lines += [
            "The server is OFFLINE right now. Old addresses do not work.",
            "A watchdog starts a new GitHub Actions run within a few minutes. Reload this file later.",
        ]

lines += [
    "",
    "Specs: GitHub-hosted ubuntu-latest runner (public repo): 4 vCPU, 16 GB RAM, 14 GB SSD.",
    "Server max players: 500. World is saved to the 'world-data' branch every 5 minutes and on clean stop, and restored on the next run.",
    f"Server log and manual restart: {os.environ.get('RUN_URL', '')}",
    f"Latest address: {repo_url}/blob/status/address.txt",
]
with open(os.path.join(out_dir, "address.txt"), "w", encoding="utf-8") as handle:
    handle.write("\n".join(lines) + "\n")
