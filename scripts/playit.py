#!/usr/bin/env python3
"""Find or create one playit.gg raw TCP tunnel to the Velocity/Eaglercraft port.

The tunnel address works for both Minecraft Java (raw TCP) and the Eaglercraft
browser client (plain HTTP page plus ws:// WebSocket on the same host and port).
Prints the public address (host:port) on stdout. Uses the official playit API
with the agent secret key from the PLAYIT_KEY environment variable.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://api.playit.gg"
TUNNEL_NAME = os.environ.get("PLAYIT_TUNNEL_NAME", "Eaglercraft 1.21.11")
LOCAL_PORT = str(os.environ.get("PLAYIT_LOCAL_PORT", "25567"))


def api(path, payload, key):
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        API + path,
        data=body,
        method="POST",
        headers={
            "Authorization": "Agent-Key " + key,
            "Content-Type": "application/json",
            "User-Agent": "eaglercraft-1.21.11-server",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        raw = exc.read()
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"playit API request failed: {exc}") from exc
    try:
        result = json.loads(raw.decode("utf-8", "replace") or "{}")
    except ValueError as exc:
        raise RuntimeError("playit API returned invalid JSON") from exc
    if result.get("status") == "success":
        return result.get("data")
    detail = result.get("data") or result
    raise RuntimeError("playit API error: " + json.dumps(detail)[:300])


def local_port_of(tunnel):
    fields = ((tunnel.get("agent_config") or {}).get("fields") or [])
    for field in fields:
        if field.get("name") == "local_port":
            return str(field.get("value", ""))
    return str(tunnel.get("local_port", ""))


def srv_port(host):
    """Playit Java tunnels publish the public port in a Minecraft SRV record."""
    try:
        url = f"https://dns.google/resolve?name=_minecraft._tcp.{host}&type=SRV"
        req = urllib.request.Request(url, headers={"User-Agent": "eaglercraft-1.21.11-server"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.load(resp)
        for ans in data.get("Answer") or []:
            if ans.get("type") != 33:
                continue
            parts = str(ans.get("data", "")).split()
            if len(parts) >= 4 and parts[2].isdigit() and parts[3].rstrip(".").lower() == host.lower():
                return parts[2]
    except Exception:  # noqa: BLE001
        pass
    return ""


def with_port(addr):
    if not addr or ":" in addr:
        return addr
    port = srv_port(addr)
    return f"{addr}:{port}" if port else addr


def address_of(tunnel):
    for entry in tunnel.get("connect_addresses") or []:
        value = entry.get("value") if isinstance(entry, dict) else None
        addr = str((value or {}).get("address") or "").strip()
        if addr and ":" in addr:
            return addr
    addr = str(tunnel.get("display_address") or "").strip()
    if addr:
        if ":" in addr:
            return addr
        port = tunnel.get("port")
        if isinstance(port, dict):
            port = port.get("from") or port.get("to")
        if port:
            return f"{addr}:{port}"
        return with_port(addr)
    domain = tunnel.get("assigned_domain") or tunnel.get("custom_domain")
    port = tunnel.get("port")
    if domain and isinstance(port, dict):
        port = port.get("from") or port.get("to")
    if domain and port:
        return f"{domain}:{port}"
    if domain:
        return with_port(str(domain))
    return ""


def find_tunnel(rundata, tunnel_id=None):
    for tunnel in rundata.get("tunnels") or []:
        if tunnel_id and tunnel.get("id") != tunnel_id:
            continue
        if tunnel_id or (local_port_of(tunnel) == LOCAL_PORT and str(tunnel.get("port_type", "tcp")) in ("tcp", "both")):
            addr = address_of(tunnel)
            if addr:
                return addr
    return ""


def main():
    # Accept the key with spaces, line breaks or surrounding quotes removed.
    key = "".join(os.environ.get("PLAYIT_KEY", "").split()).strip("\"'")
    if not key:
        print("playit: no PLAYIT_KEY", file=sys.stderr)
        return 2
    if len(key) != 64 or any(c not in "0123456789abcdefABCDEF" for c in key):
        # Never print the key itself; only its shape, so it can be checked.
        print(
            f"playit: PLAYIT_SECRET_KEY looks wrong (length {len(key)}). "
            "The agent secret key is 64 hex characters from playit.toml "
            "or the playit.gg Agent page. Paste only that value.",
            file=sys.stderr,
        )
        return 2
    try:
        rundata = api("/v1/agents/rundata", {}, key) or {}
    except Exception as exc:  # noqa: BLE001
        print(str(exc), file=sys.stderr)
        return 1
    agent_id = rundata.get("agent_id")
    if not agent_id:
        print("playit: no agent id in account data", file=sys.stderr)
        return 1
    addr = find_tunnel(rundata)
    if not addr:
        # Normal playit.gg agents have a read-only key, so the tunnel must be
        # made once in the playit.gg dashboard. Use that tunnel when it appears.
        created = None
        create_error = ""
        try:
            created = api(
                "/v1/tunnels/create",
                {
                    "name": TUNNEL_NAME[:60],
                    "protocol": {
                        "type": "raw-ports",
                        "details": {
                            "port_type": "tcp",
                            "port_count": 1,
                            "software_description": "Minecraft Java + Eaglercraft browser",
                        },
                    },
                    "origin": {
                        "type": "agent",
                        "data": {
                            "agent_id": agent_id,
                            "config": {
                                "fields": [
                                    {"name": "local_ip", "value": "127.0.0.1"},
                                    {"name": "local_port", "value": LOCAL_PORT},
                                ]
                            },
                        },
                    },
                    "endpoint": {"type": "region", "details": {"region": "global", "port": None}},
                    "enabled": True,
                },
                key,
            )
        except Exception as exc:  # noqa: BLE001
            create_error = str(exc)
        tunnel_id = created.get("id") if isinstance(created, dict) else None
        if tunnel_id:
            for _ in range(30):
                time.sleep(1)
                try:
                    rundata = api("/v1/agents/rundata", {}, key) or {}
                except Exception:  # noqa: BLE001
                    continue
                addr = find_tunnel(rundata, tunnel_id) or find_tunnel(rundata)
                if addr:
                    break
        else:
            # Keep looking for a tunnel made in the dashboard before reporting.
            for _ in range(3):
                if "NotAllowedWithReadOnly" not in create_error:
                    break
                time.sleep(2)
                try:
                    rundata = api("/v1/agents/rundata", {}, key) or {}
                except Exception:  # noqa: BLE001
                    continue
                addr = find_tunnel(rundata)
                if addr:
                    break
            if not addr:
                if "NotAllowedWithReadOnly" in create_error:
                    print(
                        "playit: no TCP tunnel to 127.0.0.1:25567 on this agent yet. "
                        "The agent key is read-only, so make the tunnel in the playit.gg "
                        "dashboard: Tunnels -> Add Tunnel -> Other (TCP), agent = your "
                        "eaglercraft agent, local IP 127.0.0.1, local port 25567. "
                        "The server checks for it every 20 seconds and uses it automatically.",
                        file=sys.stderr,
                    )
                else:
                    print(create_error or "playit: could not list or create a tunnel", file=sys.stderr)
                return 1
    if not addr:
        print("playit: tunnel exists but has no address yet", file=sys.stderr)
        return 1
    print(addr)
    return 0


if __name__ == "__main__":
    sys.exit(main())

# Restart trigger: pick up the new playit secret.
