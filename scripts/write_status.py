#!/usr/bin/env python3
"""Write address.json and address.txt for the public server status branch."""
import datetime
import json
import os
import platform
import re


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


java_addr = os.environ.get("JAVA_ADDR", "").strip()
web_url = os.environ.get("WEB_URL", "").strip()
raw_url = f"http://{java_addr}/" if java_addr else ""
java_ping = load_json(os.environ.get("JAVA_PING", "")) or {}
local_ping = load_json(os.environ.get("LOCAL_PING", "")) or {}
web_http = os.environ.get("WEB_HTTP", "").strip()
web_https_http = os.environ.get("WEB_HTTPS_HTTP", "").strip()
out_dir = os.environ.get("OUT_DIR", "/tmp/mc-public")

now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()
addr_host, _, addr_port = java_addr.partition(":")

status = {
    "updated_at": now,
    "java_address": java_addr,
    "web_url": f"{web_url}/" if web_url else "",
    "raw_url": raw_url,
    "how_to_join": {
        "java": (
            f"In Minecraft Java Edition (1.7 to 1.21.11), add a server with address {java_addr}. "
            "Then run /register <password> <password> and /login <password>."
            if java_addr
            else ""
        ),
        "browser_https": f"{web_url}/ (click WASM or JS)" if web_url else "",
        "browser_http": raw_url,
    },
    "checks": {
        "public_java_ping": java_ping,
        "local_java_ping": local_ping,
        "raw_http_status": web_http,
        "https_http_status": web_https_http,
    },
    "server": {
        "name": "Eaglercraft 1.21.11 Server",
        "proxy": "Velocity 3.5.0 with EaglerXServer and nLogin",
        "java_versions": "1.7 to 1.21.11 (ViaVersion, ViaBackwards, ViaRewind)",
        "backend": "Paper 1.21.11 with TuffX, TuffXPlus, TAB, ProtocolLib",
        "auth_limbo": "NanoLimbo 1.12.0",
        "max_players": 500,
        "world": "New world each run. World data is not saved between restarts.",
    },
    "runner": {
        "host": os.environ.get("RUNNER_NAME", platform.node()),
        "os": platform.platform(),
        "cpu_model": cpu_model(),
        "vcpu": os.cpu_count(),
        "memory_gb": mem_gb(),
        "disk": "14 GB SSD (GitHub-hosted ubuntu-latest runner)",
        "java_heap_paper": "-Xms2G -Xmx6G",
        "network": "GitHub Actions runner; Pinggy TCP tunnel; Cloudflare quick tunnel",
    },
    "run_url": os.environ.get("RUN_URL", ""),
    "server_log_tail_url": os.environ.get("RUN_URL", ""),
    "note": (
        "These public addresses change when a tunnel reconnects. "
        "GitHub Actions stops each job after about 6 hours; the next scheduled run starts a new server."
    ),
}

os.makedirs(out_dir, exist_ok=True)
with open(os.path.join(out_dir, "address.json"), "w", encoding="utf-8") as handle:
    json.dump(status, handle, indent=2)
    handle.write("\n")

lines = [
    "Eaglercraft 1.21.11 Server - public addresses",
    f"Updated (UTC): {now}",
    "",
    f"Java Edition + raw Eaglercraft address: {java_addr or 'not ready yet'}",
    f"Browser HTTPS URL: {web_url + '/' if web_url else 'not ready yet'}",
    f"Browser HTTP URL: {raw_url or 'not ready yet'}",
    "",
    "How to join (Java 1.7 - 1.21.11):",
    f"  1. Add server {java_addr or 'the address above'} in Minecraft.",
    "  2. Join, then use /register <password> <password> and /login <password>.",
    "",
    "Browser: open the HTTPS URL, click WASM or JS, wait for the game to load,",
    "then join the server shown in the list (the page points at the same host).",
    "",
    f"Public Java ping test: {json.dumps(java_ping)}",
    f"Local Java ping test: {json.dumps(local_ping)}",
    f"Raw HTTP status: {web_http or 'n/a'}; HTTPS HTTP status: {web_https_http or 'n/a'}",
    "",
    "Specs: GitHub-hosted ubuntu-latest runner (public repo): 4 vCPU, 16 GB RAM, 14 GB SSD.",
    f"Server max players: 500. Server log: {os.environ.get('RUN_URL', '')}",
    "",
    "Note: addresses change when a tunnel reconnects (Pinggy free tunnels last 60 minutes,",
    "Cloudflare quick tunnels get a new name when they restart). Each GitHub Actions job",
    "stops after about 6 hours and the schedule starts a new one about every 5 hours.",
]
with open(os.path.join(out_dir, "address.txt"), "w", encoding="utf-8") as handle:
    handle.write("\n".join(lines) + "\n")
