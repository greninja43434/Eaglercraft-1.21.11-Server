#!/usr/bin/env python3
"""Web control panel for the Eaglercraft server stack. Uses the Python standard library only."""
import base64
import datetime
import hashlib
import json
import os
import platform
import re
import secrets
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import threading
import time
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ROOT = os.path.realpath(os.environ.get("PANEL_ROOT", os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
SCRIPTS_DIR = os.path.join(ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)
import server_version  # noqa: E402
import world_store  # noqa: E402

PANEL_DIR = os.path.join(ROOT, "panel")
HOST = os.environ.get("PANEL_HOST", "127.0.0.1")
PORT = int(os.environ.get("PANEL_PORT", "8080"))
STORE_DIR = os.environ.get("PANEL_STORE_DIR", "/tmp/mc-public/panel-store")
ADDRESS_FILE = os.environ.get("PANEL_ADDRESS_FILE", "/tmp/mc-public/address.json")
SERVER_LOG = os.environ.get("PANEL_SERVER_LOG", "/tmp/mc-public/server.log")
WORK_DIR = os.environ.get("PANEL_WORK_DIR", "/tmp/mc-public")
CONTROL_DIR = os.path.join(WORK_DIR, "control")
HEAP_LIMITS = {
    "paper": os.environ.get("PANEL_PAPER_XMX", "10G"),
    "velocity": os.environ.get("PANEL_VELOCITY_XMX", "1G"),
    "limbo": os.environ.get("PANEL_LIMBO_XMX", "512M"),
}
RCON_HOST = os.environ.get("PANEL_RCON_HOST", "127.0.0.1")
RCON_PORT = int(os.environ.get("PANEL_RCON_PORT", "25575"))
RCON_PASSWORD = os.environ.get("PANEL_RCON_PASSWORD", "")
ADMIN_USER = os.environ.get("PANEL_ADMIN_USER", "sleepyroyt")
ADMIN_PASSWORD_ENV = os.environ.get("PANEL_ADMIN_PASSWORD", "")

# Seeded admin account: sleepyroyt / Second2! (PBKDF2-SHA256, 150000 rounds).
SEED_SALT = "6f6c8d1c2b6b4a6f9d0e5c1a7b3f2e90"
SEED_HASH = "e372d2c98b8b44d0a9be04d7f27c89d7ffdd51656970701fdd5f71d3cdfd86ea"
PBKDF2_ROUNDS = 150000

USERS_FILE = os.path.join(STORE_DIR, "users.json")
DELETED_FILE = os.path.join(STORE_DIR, "deleted.json")
REVISION_FILE = os.path.join(STORE_DIR, "revision")
FILES_STORE = os.path.join(STORE_DIR, "files")
NLOGIN_DB = os.path.join(ROOT, "velocity", "plugins", "nlogin", "nlogin.db")
SELECTION_FILE = os.path.join(STORE_DIR, "server-selection.json")
VERSION_JOB = {
    "status": "idle",
    "step": "",
    "message": "",
    "software": "",
    "version": "",
    "target": "",
    "started_at": None,
    "finished_at": None,
}
VERSION_JOB_LOCK = threading.Lock()
COOKIE_NAME = "panel_session"
SESSION_TTL = 12 * 3600
ALLOWED_ROOTS = ("server", "velocity", "limbo")
PLUGIN_DIRS = ("server/plugins", "velocity/plugins")
ALL_PERMS = [
    "console_view", "console_command", "server_control",
    "files_view", "files_edit", "files_upload", "files_delete",
    "plugins_view", "plugins_manage", "versions_manage",
]
PERM_IMPLIES = {
    "console_command": ["console_view"],
    "server_control": ["console_view"],
    "files_edit": ["files_view"],
    "files_upload": ["files_view"],
    "files_delete": ["files_view"],
    "plugins_manage": ["plugins_view"],
    "versions_manage": ["server_control"],
}
LEGACY_VIEW_PERMS = ["console_view", "files_view", "plugins_view"]
UPLOAD_LIMIT = 60 * 1024 * 1024
CHUNK_UPLOAD_LIMIT = 200 * 1024 * 1024
CHUNK_MAX_REQUEST = 4 * 1024 * 1024
CHUNK_MAX_PARTS = 100
UPLOAD_TMP_DIR = os.path.join(WORK_DIR, "uploads")
LOCK = threading.RLock()
SESSIONS = {}
FAILED_LOGINS = {}
_CPU = {"prev": None}
_PROC_CPU = {}
_PING_CACHE = {"at": 0, "data": None}
_WORLD_CACHE = {"at": 0, "data": None}
_JAVA_VERSION = {"value": None}
_NET_IO = {"prev": None}


def parse_size(value, default=0):
    """Turn a JVM size like 10G or 512M into bytes."""
    text = str(value or "").strip().upper()
    mult = 1
    if text.endswith("G"):
        mult, text = 1024 ** 3, text[:-1]
    elif text.endswith("M"):
        mult, text = 1024 ** 2, text[:-1]
    elif text.endswith("K"):
        mult, text = 1024, text[:-1]
    try:
        return int(float(text) * mult)
    except ValueError:
        return default


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


def normalize_perms(perms):
    if not isinstance(perms, (list, tuple)):
        return []
    chosen = [p for p in ALL_PERMS if p in perms]
    for perm in list(chosen):
        for extra in PERM_IMPLIES.get(perm, []):
            if extra not in chosen:
                chosen.append(extra)
    return [p for p in ALL_PERMS if p in chosen]


def user_perms(record):
    role = record.get("role")
    if role == "admin":
        return list(ALL_PERMS)
    if "perms" not in record and role == "viewer":
        return list(LEGACY_VIEW_PERMS)
    return normalize_perms(record.get("perms") or [])


def has_perm(user, perm):
    if user.get("role") == "admin":
        return True
    return perm in (user.get("perms") or [])


def read_json_file(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except Exception:  # noqa: BLE001
        return default


def atomic_write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp." + secrets.token_hex(4)
    with open(tmp, "wb") as handle:
        handle.write(data)
    os.replace(tmp, path)


def hash_password(password, salt_hex):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), PBKDF2_ROUNDS).hex()


def bump_revision():
    os.makedirs(STORE_DIR, exist_ok=True)
    rev = 0
    try:
        with open(REVISION_FILE, encoding="utf-8") as handle:
            rev = int(handle.read().strip() or "0")
    except Exception:  # noqa: BLE001
        rev = 0
    atomic_write(REVISION_FILE, str(rev + 1).encode("utf-8"))


def load_users():
    data = read_json_file(USERS_FILE, None)
    if not isinstance(data, dict) or not isinstance(data.get("users"), dict):
        data = {"users": {}}
    return data


def save_users(data):
    atomic_write(USERS_FILE, (json.dumps(data, indent=2) + "\n").encode("utf-8"))
    bump_revision()


def seed_admin():
    with LOCK:
        data = load_users()
        if data["users"]:
            return
        if ADMIN_PASSWORD_ENV:
            salt = secrets.token_hex(16)
            hashed = hash_password(ADMIN_PASSWORD_ENV, salt)
        else:
            salt, hashed = SEED_SALT, SEED_HASH
        data["users"][ADMIN_USER.lower()] = {
            "username": ADMIN_USER,
            "role": "admin",
            "salt": salt,
            "hash": hashed,
            "created": utc_now(),
        }
        save_users(data)


# ------------------------------------------------------------------ persistence store
def safe_rel(rel):
    rel = (rel or "").replace("\\", "/").strip("/")
    if not rel:
        return None
    parts = rel.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None
    if parts[0] not in ALLOWED_ROOTS:
        return None
    real = os.path.realpath(os.path.join(ROOT, *parts))
    root_real = os.path.realpath(ROOT)
    if real != root_real and not real.startswith(root_real + os.sep):
        return None
    return rel


def load_deleted():
    data = read_json_file(DELETED_FILE, [])
    return data if isinstance(data, list) else []


def persist_saved(rel):
    with LOCK:
        rel = safe_rel(rel)
        if not rel:
            return
        src = os.path.join(ROOT, *rel.split("/"))
        dst = os.path.join(FILES_STORE, *rel.split("/"))
        if not os.path.isfile(src):
            return
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)
        deleted = load_deleted()
        if rel in deleted:
            deleted = [x for x in deleted if x != rel]
            atomic_write(DELETED_FILE, (json.dumps(deleted, indent=2) + "\n").encode("utf-8"))
        bump_revision()


def persist_deleted(rels):
    with LOCK:
        deleted = load_deleted()
        changed = False
        for rel in rels:
            rel = safe_rel(rel)
            if not rel:
                continue
            dst = os.path.join(FILES_STORE, *rel.split("/"))
            if os.path.isfile(dst):
                os.remove(dst)
                parent = os.path.dirname(dst)
                while parent.startswith(FILES_STORE + os.sep):
                    try:
                        os.rmdir(parent)
                    except OSError:
                        break
                    parent = os.path.dirname(parent)
            if rel not in deleted:
                deleted.append(rel)
                changed = True
        if changed:
            atomic_write(DELETED_FILE, (json.dumps(deleted, indent=2) + "\n").encode("utf-8"))
            bump_revision()


def persist_move(old_rels, new_rels):
    """Save a move in panel-data: old paths deleted, new paths copied from disk."""
    with LOCK:
        deleted = load_deleted()
        changed = False
        for rel in old_rels:
            rel = safe_rel(rel)
            if not rel:
                continue
            dst = os.path.join(FILES_STORE, *rel.split("/"))
            if os.path.isfile(dst):
                os.remove(dst)
                parent = os.path.dirname(dst)
                while parent.startswith(FILES_STORE + os.sep):
                    try:
                        os.rmdir(parent)
                    except OSError:
                        break
                    parent = os.path.dirname(parent)
                changed = True
            if rel not in deleted:
                deleted.append(rel)
                changed = True
        for rel in new_rels:
            rel = safe_rel(rel)
            if not rel:
                continue
            src = os.path.join(ROOT, *rel.split("/"))
            if not os.path.isfile(src):
                continue
            dst = os.path.join(FILES_STORE, *rel.split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
            if rel in deleted:
                deleted = [x for x in deleted if x != rel]
            changed = True
        if changed:
            atomic_write(DELETED_FILE, (json.dumps(deleted, indent=2) + "\n").encode("utf-8"))
            bump_revision()


# ------------------------------------------------------------------ helpers
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")


def strip_ansi(text):
    return ANSI_RE.sub("", text)


def tail_lines(path, count=300, max_bytes=500000):
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as handle:
            if size > max_bytes:
                handle.seek(size - max_bytes)
            raw = handle.read()
    except OSError:
        return None
    text = raw.decode("utf-8", "replace")
    lines = strip_ansi(text).splitlines()
    return lines[-count:]


def fmt_proc_role(pid):
    try:
        cmd = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\x00", b" ").decode("utf-8", "replace").strip()
        cwd = os.readlink(f"/proc/{pid}/cwd")
    except OSError:
        return None, "", ""
    low = (cmd + " " + cwd).lower()
    if "panel.py" in cmd:
        return "panel", cmd, cwd
    if "java" not in os.path.basename(cmd.split(" ")[0] if cmd else ""):
        return None, cmd, cwd
    if "velocity" in low:
        return "velocity", cmd, cwd
    if "limbo" in low:
        return "limbo", cmd, cwd
    return "paper", cmd, cwd


PROC_META = {
    "paper": {"name": "Survival Server", "port": 25565},
    "velocity": {"name": "Velocity Proxy", "port": 25567},
    "limbo": {"name": "NanoLimbo Auth", "port": 25566},
    "panel": {"name": "Control Panel", "port": 8080},
}


def read_stat(pid):
    try:
        data = open(f"/proc/{pid}/stat", encoding="utf-8", errors="replace").read()
    except OSError:
        return None
    end = data.rfind(")")
    rest = data[end + 2:].split()
    if len(rest) < 20:
        return None
    return {
        "ticks": int(rest[11]) + int(rest[12]),
        "threads": int(rest[17]),
        "starttime": int(rest[19]),
    }


def read_rss(pid):
    try:
        with open(f"/proc/{pid}/status", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError):
        pass
    return 0


def proc_ticks_hz():
    try:
        return os.sysconf(os.sysconf_names["SC_CLK_TCK"])
    except Exception:  # noqa: BLE001
        return 100


def scan_processes():
    now = time.time()
    hz = proc_ticks_hz()
    try:
        uptime = float(open("/proc/uptime", encoding="utf-8").read().split()[0])
    except Exception:  # noqa: BLE001
        uptime = 0.0
    result = []
    seen = set()
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        pid = int(entry)
        role, cmd, cwd = fmt_proc_role(pid)
        if role is None or role in seen:
            continue
        stat = read_stat(pid)
        if stat is None:
            continue
        seen.add(role)
        prev = _PROC_CPU.get(pid)
        cpu = 0.0
        if prev and now > prev["at"]:
            cpu = max(0.0, (stat["ticks"] - prev["ticks"]) / hz / (now - prev["at"]) * 100.0)
        _PROC_CPU[pid] = {"ticks": stat["ticks"], "at": now}
        meta = PROC_META.get(role, {"name": role, "port": 0})
        result.append({
            "id": role,
            "role": role,
            "name": meta["name"],
            "port": meta["port"],
            "pid": pid,
            "cpu_percent": round(cpu, 1),
            "memory_bytes": read_rss(pid),
            "threads": stat["threads"],
            "uptime_seconds": max(0, int(uptime - stat["starttime"] / hz)),
            "cmdline": cmd[:300],
        })
    order = {"paper": 0, "velocity": 1, "limbo": 2, "panel": 3}
    result.sort(key=lambda p: order.get(p["role"], 9))
    return result


def read_proc_stat():
    try:
        with open("/proc/stat", encoding="utf-8") as handle:
            parts = handle.readline().split()[1:]
        values = [int(x) for x in parts]
        total = sum(values)
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        return total, idle
    except Exception:  # noqa: BLE001
        return None


def cpu_percent():
    prev = _CPU["prev"]
    cur = read_proc_stat()
    if cur is None:
        return 0.0
    if prev is None:
        prev = (_CPU["prev"] or cur)
        time.sleep(0.15)
        cur = read_proc_stat() or cur
    _CPU["prev"] = cur
    d_total = cur[0] - prev[0]
    d_idle = cur[1] - prev[1]
    if d_total <= 0:
        return 0.0
    return round(max(0.0, min(100.0, 100.0 * (1.0 - d_idle / d_total))), 1)


def memory_info():
    info = {}
    try:
        with open("/proc/meminfo", encoding="utf-8") as handle:
            for line in handle:
                key, _, rest = line.partition(":")
                info[key] = int(rest.strip().split()[0]) * 1024
    except Exception:  # noqa: BLE001
        pass
    total = info.get("MemTotal", 0)
    available = info.get("MemAvailable", info.get("MemFree", 0))
    used = max(0, total - available)
    swap_total = info.get("SwapTotal", 0)
    swap_free = info.get("SwapFree", 0)
    return {
        "total": total,
        "used": used,
        "available": available,
        "percent": round(100.0 * used / total, 1) if total else 0,
        "swap_total": swap_total,
        "swap_used": max(0, swap_total - swap_free),
    }


def net_io():
    """Read total and current network bytes per second from /proc/net/dev."""
    rx = tx = 0
    try:
        with open("/proc/net/dev", encoding="utf-8") as handle:
            for line in handle.readlines()[2:]:
                name, _, rest = line.partition(":")
                if name.strip() == "lo":
                    continue
                parts = rest.split()
                if len(parts) >= 9:
                    rx += int(parts[0])
                    tx += int(parts[8])
    except Exception:  # noqa: BLE001
        return {"available": False}
    now = time.time()
    prev = _NET_IO["prev"]
    rx_bps = tx_bps = 0.0
    if prev and now > prev["at"]:
        dt = now - prev["at"]
        rx_bps = max(0.0, (rx - prev["rx"]) / dt)
        tx_bps = max(0.0, (tx - prev["tx"]) / dt)
    elif prev is None:
        _NET_IO["prev"] = {"rx": rx, "tx": tx, "at": now - 1.0}
    _NET_IO["prev"] = {"rx": rx, "tx": tx, "at": now}
    return {
        "available": True,
        "rx_bps": round(rx_bps),
        "tx_bps": round(tx_bps),
        "rx_total": rx,
        "tx_total": tx,
    }


def disk_info():
    usage = shutil.disk_usage(ROOT)
    return {
        "total": usage.total,
        "used": usage.used,
        "free": usage.free,
        "percent": round(100.0 * usage.used / usage.total, 1) if usage.total else 0,
    }


def cpu_model():
    try:
        with open("/proc/cpuinfo", encoding="utf-8") as handle:
            for line in handle:
                if line.lower().startswith("model name"):
                    return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or "unknown"


def java_version():
    if _JAVA_VERSION["value"] is None:
        value = "unknown"
        try:
            proc = subprocess.run(
                [os.environ.get("JAVA_BIN", "java"), "-version"],
                capture_output=True, text=True, timeout=10,
            )
            text = (proc.stderr or proc.stdout or "").strip()
            value = text.splitlines()[0] if text else "unknown"
        except Exception:  # noqa: BLE001
            pass
        _JAVA_VERSION["value"] = value
    return _JAVA_VERSION["value"]


def ping_local():
    now = time.time()
    if _PING_CACHE["data"] is not None and now - _PING_CACHE["at"] < 4:
        return _PING_CACHE["data"]
    data = {"ok": False}
    try:
        proc = subprocess.run(
            ["python3", os.path.join(ROOT, "scripts", "mc_ping.py"), "127.0.0.1", "25567", "2"],
            capture_output=True, text=True, timeout=5,
        )
        data = json.loads(proc.stdout.strip() or "{}")
    except Exception:  # noqa: BLE001
        pass
    _PING_CACHE.update({"at": now, "data": data})
    return data


def world_info():
    now = time.time()
    if _WORLD_CACHE["data"] is not None and now - _WORLD_CACHE["at"] < 30:
        return _WORLD_CACHE["data"]
    name = "world"
    try:
        with open(os.path.join(ROOT, "server", "server.properties"), encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith("level-name="):
                    name = line.split("=", 1)[1].strip() or "world"
    except OSError:
        pass
    total = 0
    count = 0
    for entry in os.listdir(os.path.join(ROOT, "server")):
        if entry == name or entry.startswith(name + "_") or entry.startswith("world"):
            full = os.path.join(ROOT, "server", entry)
            if not os.path.isdir(full):
                continue
            for root_dir, _, files in os.walk(full):
                for f in files:
                    count += 1
                    if count > 60000:
                        break
                    try:
                        total += os.path.getsize(os.path.join(root_dir, f))
                    except OSError:
                        pass
                if count > 60000:
                    break
    data = {"name": name, "size_bytes": total}
    _WORLD_CACHE.update({"at": now, "data": data})
    return data


def nlogin_status():
    if not os.path.isfile(NLOGIN_DB):
        return {"present": False, "accounts": None, "modified": None}
    accounts = None
    try:
        conn = sqlite3.connect(f"file:{NLOGIN_DB}?mode=ro", uri=True, timeout=2)
        try:
            accounts = conn.execute("SELECT COUNT(*) FROM nlogin").fetchone()[0]
        finally:
            conn.close()
    except Exception:  # noqa: BLE001
        accounts = None
    modified = datetime.datetime.fromtimestamp(os.path.getmtime(NLOGIN_DB), datetime.timezone.utc).replace(microsecond=0).isoformat()
    return {"present": True, "accounts": accounts, "modified": modified}


def plugins_count():
    result = {}
    for key, rel in (("paper", "server/plugins"), ("velocity", "velocity/plugins")):
        folder = os.path.join(ROOT, *rel.split("/"))
        try:
            result[key] = sum(1 for n in os.listdir(folder) if n.lower().endswith(".jar") and os.path.isfile(os.path.join(folder, n)))
        except OSError:
            result[key] = 0
    return result


def plugin_lists():
    result = {}
    for key, rel in (("paper", "server/plugins"), ("velocity", "velocity/plugins")):
        folder = os.path.join(ROOT, *rel.split("/"))
        items = []
        try:
            for name in sorted(os.listdir(folder), key=str.lower):
                full = os.path.join(folder, name)
                if name.lower().endswith(".jar") and os.path.isfile(full):
                    items.append({
                        "name": name,
                        "path": rel + "/" + name,
                        "size": os.path.getsize(full),
                        "modified": datetime.datetime.fromtimestamp(os.path.getmtime(full), datetime.timezone.utc).replace(microsecond=0).isoformat(),
                    })
        except OSError:
            pass
        result[key] = items
    return result


def rcon_command(command, timeout=5.0):
    with socket.create_connection((RCON_HOST, RCON_PORT), timeout=timeout) as sock:
        sock.settimeout(timeout)

        def send(rid, ptype, body):
            payload = struct.pack("<ii", rid, ptype) + body.encode("utf-8") + b"\x00\x00"
            sock.sendall(struct.pack("<i", len(payload)) + payload)

        def recv():
            raw = b""
            while len(raw) < 4:
                chunk = sock.recv(4 - len(raw))
                if not chunk:
                    raise ConnectionError("connection closed")
                raw += chunk
            (length,) = struct.unpack("<i", raw)
            data = b""
            while len(data) < length:
                chunk = sock.recv(length - len(data))
                if not chunk:
                    raise ConnectionError("connection closed")
                data += chunk
            rid, ptype = struct.unpack("<ii", data[:8])
            return rid, ptype, data[8:-2].decode("utf-8", "replace")

        send(1, 3, RCON_PASSWORD)
        rid, ptype, _ = recv()
        if rid == -1:
            raise PermissionError("RCON login failed")
        send(2, 2, command)
        deadline = time.time() + timeout
        while time.time() < deadline:
            rid, ptype, body = recv()
            if rid == 2 and ptype == 0:
                return body
        return ""


def run_console_command(command):
    if not RCON_PASSWORD:
        return False, "Console commands are not enabled on this server."
    try:
        return True, rcon_command(command)
    except PermissionError:
        return False, "RCON login failed. Check that the Paper server is running."
    except Exception as exc:  # noqa: BLE001
        return False, f"Could not reach the Paper server: {exc}"


# ------------------------------------------------------------------ versions
def current_selection():
    data = read_json_file(SELECTION_FILE, None)
    if isinstance(data, dict):
        software = str(data.get("software") or "").strip().lower()
        version = str(data.get("version") or "").strip()
        if software in server_version.SOFTWARE and server_version.RELEASE_RE.fullmatch(version):
            return {
                "software": software,
                "version": version,
                "updated_at": data.get("updated_at"),
                "display": server_version.display_name(software, version),
            }
    sel = dict(server_version.DEFAULT)
    return {
        "software": sel["software"],
        "version": sel["version"],
        "updated_at": None,
        "display": server_version.display_name(sel["software"], sel["version"]),
    }


def version_job_snapshot():
    with VERSION_JOB_LOCK:
        return dict(VERSION_JOB)


def set_version_job(**fields):
    with VERSION_JOB_LOCK:
        VERSION_JOB.update(fields)
        return dict(VERSION_JOB)


def version_payload():
    selection = current_selection()
    running = any(p["role"] == "paper" for p in scan_processes())
    software = []
    versions = {}
    for key, meta in server_version.SOFTWARE.items():
        software.append({"id": key, "name": meta["name"], "note": meta.get("note", "")})
        versions[key] = server_version.fast_versions(key)
    return {
        "now": utc_now(),
        "server": {"id": "paper", "name": "Survival", "running": running},
        "servers": [
            {
                "id": "paper", "name": "Survival", "changeable": True,
                "type": selection["display"],
                "note": "You can change the software and Minecraft version of this server.",
            },
            {
                "id": "velocity", "name": "Proxy", "changeable": False,
                "type": "Velocity 3.5.0 + EaglerXServer",
                "note": "Fixed. The Proxy is the public entry point for Java and browser players.",
            },
            {
                "id": "limbo", "name": "Auth", "changeable": False,
                "type": "NanoLimbo 1.12.0 + nLogin",
                "note": "Fixed. The Auth server holds players for /register and /login.",
            },
        ],
        "software": software,
        "versions": versions,
        "current": selection,
        "delete_items": [
            "server/plugins (all plugins and plugin configs)",
            "server/logs",
            "server/versions",
            "all world folders",
            "server/bukkit.yml",
            "server/server.jar",
        ],
        "keep_items": [
            "server/config folder",
            "server/server.properties",
            "other server files you did not delete",
        ],
        "job": version_job_snapshot(),
    }


def write_control(server, action):
    os.makedirs(CONTROL_DIR, exist_ok=True)
    atomic_write(os.path.join(CONTROL_DIR, server + ".cmd"), action.encode("utf-8"))


def paper_running():
    return any(p["role"] == "paper" for p in scan_processes())


def collect_files_under(rel):
    base = os.path.join(ROOT, *rel.split("/"))
    rels = []
    if os.path.isdir(base):
        for root_dir, _, files in os.walk(base):
            for name in files:
                rels.append(os.path.relpath(os.path.join(root_dir, name), ROOT).replace(os.sep, "/"))
    elif os.path.isfile(base):
        rels.append(rel)
    return rels


def stored_files_under(rel):
    base = os.path.join(FILES_STORE, *rel.split("/"))
    rels = []
    if os.path.isdir(base):
        for root_dir, _, files in os.walk(base):
            for name in files:
                rels.append(os.path.relpath(os.path.join(root_dir, name), FILES_STORE).replace(os.sep, "/"))
    return rels


def remove_path(path):
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    elif os.path.exists(path) or os.path.islink(path):
        os.remove(path)


def start_version_swap(software, version):
    server_dir = os.path.join(ROOT, "server")
    jar_path = os.path.join(server_dir, "server.jar")
    download_path = os.path.join(server_dir, "server.jar.download")
    target = server_version.display_name(software, version)
    stopped_for_swap = False
    set_version_job(
        status="running", step="download", message=f"Downloading {target}...",
        software=software, version=version, target=target,
        started_at=utc_now(), finished_at=None,
    )
    try:
        os.makedirs(server_dir, exist_ok=True)
        # Download under a different name first, so the old server keeps its jar.
        server_version.download(software, version, download_path)

        set_version_job(step="stop", message="Stopping the Survival server...")
        if paper_running():
            stopped_for_swap = True
            write_control("paper", "stop")
            deadline = time.time() + 80
            while time.time() < deadline and paper_running():
                time.sleep(1)
            if paper_running():
                raise RuntimeError("The Survival server did not stop in time. Nothing was deleted.")

        set_version_job(step="delete", message="Deleting plugins, logs, versions, world folders, bukkit.yml and server.jar...")
        removed_rels = []
        for rel in ("server/plugins", "server/logs", "server/versions", "server/bukkit.yml"):
            removed_rels.extend(collect_files_under(rel))
        if os.path.isfile(jar_path):
            removed_rels.append("server/server.jar")
        worlds = world_store.world_folders(server_dir)
        for world in worlds:
            removed_rels.extend(stored_files_under("server/" + world))
        # server/config and server/server.properties stay until a person deletes them.
        for rel in ("server/plugins", "server/logs", "server/versions", "server/bukkit.yml"):
            remove_path(os.path.join(ROOT, *rel.split("/")))
        for world in worlds:
            remove_path(os.path.join(server_dir, world))
        remove_path(jar_path)
        removed_rels = [
            r for r in removed_rels
            if not r.startswith("server/config/") and r != "server/server.properties"
        ]
        if removed_rels:
            persist_deleted(sorted(set(removed_rels)))
        try:
            os.makedirs(WORK_DIR, exist_ok=True)
            with open(os.path.join(WORK_DIR, "world-reset.requested"), "w", encoding="utf-8") as handle:
                handle.write(utc_now() + "\n")
        except OSError:
            pass

        set_version_job(step="install", message=f"Installing {target}...")
        os.replace(download_path, jar_path)
        with LOCK:
            server_version.save_selection(SELECTION_FILE, software, version)
            bump_revision()

        set_version_job(step="start", message="Starting the Survival server...")
        write_control("paper", "start")
        deadline = time.time() + 30
        while time.time() < deadline and not paper_running():
            time.sleep(1)
        set_version_job(
            status="done", step="done",
            message=f"{target} is installed. The Survival server is starting.",
            finished_at=utc_now(),
        )
    except Exception as exc:  # noqa: BLE001
        try:
            remove_path(download_path)
        except OSError:
            pass
        if stopped_for_swap and not paper_running() and os.path.isfile(jar_path):
            try:
                write_control("paper", "start")
            except OSError:
                pass
        set_version_job(
            status="failed", step="failed",
            message=f"Install failed: {exc}",
            finished_at=utc_now(),
        )


def overview():
    procs = scan_processes()
    by_role = {p["role"]: p for p in procs}
    addrs = read_json_file(ADDRESS_FILE, {})
    mem = memory_info()
    try:
        load = list(os.getloadavg())
    except OSError:
        load = [0.0, 0.0, 0.0]
    try:
        uptime_seconds = float(open("/proc/uptime", encoding="utf-8").read().split()[0])
    except Exception:  # noqa: BLE001
        uptime_seconds = 0.0
    try:
        cores = os.cpu_count() or 0
    except Exception:  # noqa: BLE001
        cores = 0
    ping = ping_local()
    w = world_info()
    nlog = nlogin_status()
    counts = plugins_count()
    selection = current_selection()
    servers = [
        {
            "console": "paper",
            "name": "Eaglercraft Survival",
            "type": selection["display"],
            "memory_limit_bytes": parse_size(HEAP_LIMITS["paper"]),
            "memory_limit_label": HEAP_LIMITS["paper"],
            "running": "paper" in by_role,
            "pid": by_role.get("paper", {}).get("pid"),
            "port": 25565,
            "cpu_percent": by_role.get("paper", {}).get("cpu_percent"),
            "memory_bytes": by_role.get("paper", {}).get("memory_bytes"),
            "uptime_seconds": by_role.get("paper", {}).get("uptime_seconds"),
            "note": "Main survival world. Only reachable through the Velocity proxy.",
        },
        {
            "console": "velocity",
            "name": "Velocity Proxy",
            "type": "Velocity 3.5.0 + EaglerXServer",
            "memory_limit_bytes": parse_size(HEAP_LIMITS["velocity"]),
            "memory_limit_label": HEAP_LIMITS["velocity"],
            "running": "velocity" in by_role,
            "pid": by_role.get("velocity", {}).get("pid"),
            "port": 25567,
            "cpu_percent": by_role.get("velocity", {}).get("cpu_percent"),
            "memory_bytes": by_role.get("velocity", {}).get("memory_bytes"),
            "uptime_seconds": by_role.get("velocity", {}).get("uptime_seconds"),
            "note": "Public entry point for Java Edition and browser players.",
        },
        {
            "console": "limbo",
            "name": "Auth Limbo",
            "type": "NanoLimbo 1.12.0 + nLogin",
            "memory_limit_bytes": parse_size(HEAP_LIMITS["limbo"]),
            "memory_limit_label": HEAP_LIMITS["limbo"],
            "running": "limbo" in by_role,
            "pid": by_role.get("limbo", {}).get("pid"),
            "port": 25566,
            "cpu_percent": by_role.get("limbo", {}).get("cpu_percent"),
            "memory_bytes": by_role.get("limbo", {}).get("memory_bytes"),
            "uptime_seconds": by_role.get("limbo", {}).get("uptime_seconds"),
            "note": "Holds players while they run /register and /login.",
        },
    ]
    return {
        "now": utc_now(),
        "addresses": {
            "state": addrs.get("state"),
            "java_address": addrs.get("java_address", ""),
            "web_url": addrs.get("web_url", ""),
            "raw_url": addrs.get("raw_url", ""),
            "panel_url": addrs.get("panel_url", ""),
            "updated_at": addrs.get("updated_at"),
        },
        "address_json": addrs,
        "host": {
            "hostname": socket.gethostname(),
            "os": platform.platform(),
            "kernel": platform.release(),
            "cpu_model": cpu_model(),
            "cores": cores,
            "load": load,
            "cpu_percent": cpu_percent(),
            "memory": mem,
            "disk": disk_info(),
            "uptime_seconds": int(uptime_seconds),
            "java_version": java_version(),
            "runner": f"GitHub Actions ubuntu-latest ({cores} vCPU, {round(mem.get('total', 0) / 1024 ** 3, 1)} GB RAM)",
        },
        "network": ping,
        "net_io": net_io(),
        "processes": procs,
        "servers": servers,
        "world": {
            "name": w["name"],
            "size_bytes": w["size_bytes"],
            "nlogin_present": nlog["present"],
            "nlogin_accounts": nlog["accounts"],
            "nlogin_modified": nlog["modified"],
        },
        "plugins": counts,
        "server_version": selection,
    }


# ------------------------------------------------------------------ sessions
def current_user(handler):
    raw = handler.headers.get("Cookie", "")
    jar = cookies.SimpleCookie()
    try:
        jar.load(raw)
    except cookies.CookieError:
        return None
    morsel = jar.get(COOKIE_NAME)
    if morsel is None:
        return None
    token = morsel.value
    with LOCK:
        session = SESSIONS.get(token)
        if not session:
            return None
        if session["expires"] < time.time():
            SESSIONS.pop(token, None)
            return None
        users = load_users()["users"]
        user = users.get(session["username"])
        if not user:
            return None
        return {"username": user["username"], "role": user["role"], "perms": user_perms(user)}


class Handler(BaseHTTPRequestHandler):
    server_version = "SleepyPanel/1.0"
    protocol_version = "HTTP/1.0"

    def log_message(self, fmt, *args):
        print("[panel] " + (fmt % args), flush=True)

    # ---------------- response helpers
    def send_json(self, obj, status=200, extra=None):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra or []):
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, status, message):
        self.send_json({"error": message}, status)

    def send_bytes(self, body, content_type, status=200, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra or []):
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def read_body(self, limit=UPLOAD_LIMIT):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length < 0 or length > limit:
            raise ValueError("Request is too large.")
        return self.rfile.read(length) if length else b""

    def discard_body(self, limit=4 * 1024 * 1024):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if 0 < length <= limit:
            try:
                self.rfile.read(length)
            except OSError:
                pass

    def read_json(self):
        raw = self.read_body(2 * 1024 * 1024)
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
        except Exception as exc:  # noqa: BLE001
            raise ValueError("Invalid JSON body.") from exc
        if not isinstance(data, dict):
            raise ValueError("Invalid JSON body.")
        return data

    def is_https(self):
        proto = (self.headers.get("X-Forwarded-Proto") or "").lower()
        return proto == "https" or os.environ.get("PANEL_COOKIE_SECURE", "") == "1"

    def session_cookie(self, token, max_age):
        parts = [f"{COOKIE_NAME}={token}", "Path=/", "HttpOnly", "SameSite=Lax", f"Max-Age={max_age}"]
        if self.is_https():
            parts.append("Secure")
        return "; ".join(parts)

    # ---------------- dispatch
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            if path in ("/", "/index.html"):
                return self.static_file("index.html", "text/html; charset=utf-8")
            if path == "/app.js":
                return self.static_file("app.js", "text/javascript; charset=utf-8")
            if path == "/style.css":
                return self.static_file("style.css", "text/css; charset=utf-8")
            if path == "/favicon.ico":
                return self.send_bytes(b"", "image/x-icon", 204)
            if path == "/api/health":
                return self.send_json({"ok": True})
            if path == "/api/me":
                user = current_user(self)
                if not user:
                    return self.send_error_json(401, "Not logged in.")
                return self.send_json({"user": user})
            if not path.startswith("/api/"):
                return self.send_error_json(404, "Not found.")
            user = current_user(self)
            if not user:
                return self.send_error_json(401, "Not logged in.")
            if path == "/api/overview":
                return self.send_json(overview())
            if path == "/api/console":
                if not has_perm(user, "console_view"):
                    return self.send_error_json(403, "You do not have permission to view the console.")
                return self.api_console(query)
            if path == "/api/files":
                if not has_perm(user, "files_view"):
                    return self.send_error_json(403, "You do not have permission to view files.")
                return self.api_files(query, user)
            if path == "/api/file":
                return self.api_file(query, user)
            if path == "/api/plugins":
                if not has_perm(user, "plugins_view"):
                    return self.send_error_json(403, "You do not have permission to view plugins.")
                return self.send_json(plugin_lists())
            if path == "/api/users":
                return self.api_users(user)
            if path == "/api/version":
                if not has_perm(user, "versions_manage"):
                    return self.send_error_json(403, "You do not have permission to change the server version.")
                return self.send_json(version_payload())
            return self.send_error_json(404, "Not found.")
        except BrokenPipeError:
            pass
        except Exception as exc:  # noqa: BLE001
            print(f"[panel] ERROR {type(exc).__name__}: {exc}", flush=True)
            try:
                self.send_error_json(500, "Server error.")
            except Exception:  # noqa: BLE001
                pass

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            if self.headers.get("X-Panel-Request") != "1":
                return self.send_error_json(403, "Missing request header.")
            if path == "/api/login":
                return self.api_login()
            if path == "/api/register":
                return self.api_register()
            if path == "/api/logout":
                self.read_body(4096)
                return self.api_logout()
            user = current_user(self)
            if not user:
                self.read_body(4096)
                return self.send_error_json(401, "Not logged in.")
            if path == "/api/command":
                return self.api_command(user)
            if path == "/api/power":
                return self.api_power(user)
            if path == "/api/file":
                return self.api_file_save(user)
            if path == "/api/upload":
                return self.api_upload(query, user)
            if path == "/api/upload-chunk":
                return self.api_upload_chunk(query, user)
            if path == "/api/upload-finish":
                return self.api_upload_finish(query, user)
            if path == "/api/mkdir":
                return self.api_mkdir(user)
            if path == "/api/delete":
                return self.api_delete(user)
            if path == "/api/move":
                return self.api_move(user)
            if path == "/api/usercreate":
                return self.api_user_create(user)
            if path == "/api/userperms":
                return self.api_user_perms(user)
            if path == "/api/userdelete":
                return self.api_user_delete(user)
            if path in ("/api/version-swap", "/api/version/swap"):
                return self.api_version_swap(user)
            self.read_body(4096)
            return self.send_error_json(404, "Not found.")
        except BrokenPipeError:
            pass
        except Exception as exc:  # noqa: BLE001
            print(f"[panel] ERROR {type(exc).__name__}: {exc}", flush=True)
            try:
                self.send_error_json(500, "Server error.")
            except Exception:  # noqa: BLE001
                pass

    def static_file(self, name, content_type):
        full = os.path.join(PANEL_DIR, name)
        if not os.path.isfile(full):
            return self.send_error_json(404, "Not found.")
        with open(full, "rb") as handle:
            body = handle.read()
        extra = [("Cache-Control", "no-cache")]
        self.send_bytes(body, content_type, 200, extra)

    # ---------------- auth
    def too_many_attempts(self):
        ip = self.client_address[0]
        now = time.time()
        entry = FAILED_LOGINS.get(ip)
        if entry and entry[1] > now and entry[0] >= 8:
            return True
        return False

    def note_failed_login(self, ip):
        now = time.time()
        entry = FAILED_LOGINS.get(ip)
        if not entry or entry[1] < now:
            FAILED_LOGINS[ip] = [1, now + 300]
        else:
            entry[0] += 1

    def api_login(self):
        if self.too_many_attempts():
            self.read_body(4096)
            return self.send_error_json(429, "Too many failed logins. Wait 5 minutes and try again.")
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        with LOCK:
            users = load_users()["users"]
            record = users.get(username.lower())
        if not record or not secrets.compare_digest(hash_password(password, record["salt"]), record["hash"]):
            self.note_failed_login(self.client_address[0])
            time.sleep(0.4)
            return self.send_error_json(401, "Wrong username or password.")
        token = secrets.token_urlsafe(32)
        with LOCK:
            SESSIONS[token] = {"username": username.lower(), "expires": time.time() + SESSION_TTL}
        return self.send_json(
            {"ok": True, "user": {"username": record["username"], "role": record["role"], "perms": user_perms(record)}},
            extra=[("Set-Cookie", self.session_cookie(token, SESSION_TTL))],
        )

    def api_register(self):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        if not re.fullmatch(r"[A-Za-z0-9_]{3,16}", username):
            return self.send_error_json(400, "Username must be 3 to 16 letters, numbers or _.")
        if len(password) < 6:
            return self.send_error_json(400, "Password must have at least 6 characters.")
        if len(password) > 128:
            return self.send_error_json(400, "Password is too long.")
        key = username.lower()
        with LOCK:
            data_users = load_users()
            if key in data_users["users"]:
                return self.send_error_json(409, "That username already exists.")
            salt = secrets.token_hex(16)
            record = {
                "username": username,
                "role": "user",
                "perms": [],
                "salt": salt,
                "hash": hash_password(password, salt),
                "created": utc_now(),
            }
            data_users["users"][key] = record
            save_users(data_users)
            token = secrets.token_urlsafe(32)
            SESSIONS[token] = {"username": key, "expires": time.time() + SESSION_TTL}
        return self.send_json(
            {"ok": True, "user": {"username": username, "role": "user", "perms": []}},
            extra=[("Set-Cookie", self.session_cookie(token, SESSION_TTL))],
        )

    def api_logout(self):
        raw = self.headers.get("Cookie", "")
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw)
            morsel = jar.get(COOKIE_NAME)
            if morsel is not None:
                with LOCK:
                    SESSIONS.pop(morsel.value, None)
        except cookies.CookieError:
            pass
        return self.send_json({"ok": True}, extra=[("Set-Cookie", self.session_cookie("", 0))])

    # ---------------- console
    def api_console(self, query):
        server = (query.get("server") or ["paper"])[0]
        try:
            lines = max(1, min(2000, int((query.get("lines") or ["300"])[0])))
        except ValueError:
            lines = 300
        if server == "all":
            # Startup log first, then the optional playit.gg tunnel log.
            merged = tail_lines(SERVER_LOG, lines) or []
            playit_log = os.path.join(WORK_DIR, "playit.log")
            playit_lines = tail_lines(playit_log, max(1, lines // 2))
            if playit_lines:
                merged = merged + ["--- playit.gg ---"] + playit_lines
            return self.send_json({"server": server, "source": os.path.basename(SERVER_LOG), "lines": merged[-lines:]})
        candidates = {
            "paper": [os.path.join(WORK_DIR, "paper.log"), os.path.join(ROOT, "server", "logs", "latest.log"), SERVER_LOG],
            "velocity": [os.path.join(WORK_DIR, "velocity.log"), os.path.join(ROOT, "velocity", "logs", "latest.log"), SERVER_LOG],
            "limbo": [os.path.join(WORK_DIR, "limbo.log"), os.path.join(ROOT, "limbo", "logs", "latest.log"), SERVER_LOG],
        }.get(server, [SERVER_LOG])
        for path in candidates:
            result = tail_lines(path, lines)
            if result is not None:
                return self.send_json({"server": server, "source": os.path.basename(path), "lines": result})
        return self.send_json({"server": server, "source": None, "lines": []})

    def api_command(self, user):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        command = str(data.get("command", "")).strip()
        if not command:
            return self.send_error_json(400, "Command is empty.")
        if len(command) > 500:
            return self.send_error_json(400, "Command is too long.")
        if not has_perm(user, "console_command"):
            return self.send_error_json(403, "You do not have permission to send commands.")
        ok, output = run_console_command(command)
        if not ok:
            return self.send_error_json(502, output)
        return self.send_json({"ok": True, "output": output})

    def api_power(self, user):
        if not has_perm(user, "server_control"):
            self.read_body(4096)
            return self.send_error_json(403, "You do not have permission to start or stop servers.")
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        server = str(data.get("server", "")).strip().lower()
        action = str(data.get("action", "")).strip().lower()
        if server not in ("paper", "velocity", "limbo"):
            return self.send_error_json(400, "Unknown server.")
        if action not in ("start", "stop", "restart"):
            return self.send_error_json(400, "Unknown action.")
        procs = scan_processes()
        running = any(p["role"] == server for p in procs)
        if action == "start" and running:
            return self.send_error_json(409, "This server is already running.")
        if action in ("stop", "restart") and not running:
            return self.send_error_json(409, "This server is not running.")
        try:
            os.makedirs(CONTROL_DIR, exist_ok=True)
            atomic_write(os.path.join(CONTROL_DIR, server + ".cmd"), action.encode("utf-8"))
        except OSError as exc:
            return self.send_error_json(500, f"Could not send the command: {exc}")
        if server == "paper" and action in ("stop", "restart"):
            # Ask Paper to stop cleanly so it saves the world. The supervisor
            # starts it again for a restart, or keeps it stopped for a stop.
            try:
                rcon_command("stop", timeout=3.0)
            except Exception:  # noqa: BLE001
                pass
        return self.send_json({"ok": True, "server": server, "action": action})

    # ---------------- versions
    def api_version_swap(self, user):
        if not has_perm(user, "versions_manage"):
            self.read_body(4096)
            return self.send_error_json(403, "You do not have permission to change the server version.")
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        server = str(data.get("server", "paper")).strip().lower()
        if server != "paper":
            return self.send_error_json(400, "The version can only be changed for the Survival server. The Proxy and Auth servers are fixed.")
        software = str(data.get("software", "")).strip().lower()
        version = str(data.get("version", "")).strip()
        if software not in server_version.SOFTWARE:
            return self.send_error_json(400, "Unknown server software.")
        if not server_version.RELEASE_RE.fullmatch(version):
            return self.send_error_json(400, "Choose a Minecraft version.")
        available = server_version.fast_versions(software)
        if version not in available:
            return self.send_error_json(400, f"{server_version.software_name(software)} {version} is not available.")
        with VERSION_JOB_LOCK:
            if VERSION_JOB.get("status") == "running":
                return self.send_error_json(409, "A version install is already running. Wait for it to finish.")
            VERSION_JOB.clear()
            VERSION_JOB.update({
                "status": "running",
                "step": "starting",
                "message": "Starting the install...",
                "software": software,
                "version": version,
                "target": server_version.display_name(software, version),
                "started_at": utc_now(),
                "finished_at": None,
            })
        threading.Thread(target=start_version_swap, args=(software, version), daemon=True).start()
        return self.send_json({"ok": True, "job": version_job_snapshot()}, 202)

    # ---------------- files
    def list_entries(self, rel):
        target = os.path.join(ROOT, *rel.split("/")) if rel else ROOT
        entries = []
        if rel == "":
            names = [r for r in ALLOWED_ROOTS if os.path.isdir(os.path.join(ROOT, r))]
        else:
            names = sorted(os.listdir(target), key=str.lower)
        for name in names:
            full = os.path.join(target, name)
            try:
                st = os.lstat(full)
            except OSError:
                continue
            is_dir = os.path.isdir(full) and not os.path.islink(full)
            entries.append({
                "name": name,
                "is_dir": is_dir,
                "size": 0 if is_dir else st.st_size,
                "modified": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).replace(microsecond=0).isoformat(),
            })
        entries.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))
        return entries

    def api_files(self, query, user):
        rel = (query.get("path") or [""])[0].strip()
        if rel == "":
            return self.send_json({"path": "", "entries": self.list_entries("")})
        safe = safe_rel(rel)
        if not safe:
            return self.send_error_json(400, "Path is not allowed.")
        target = os.path.join(ROOT, *safe.split("/"))
        if not os.path.isdir(target):
            return self.send_error_json(404, "Folder not found.")
        return self.send_json({"path": safe, "entries": self.list_entries(safe)})

    def api_file(self, query, user):
        rel = (query.get("path") or [""])[0].strip()
        raw = (query.get("raw") or ["0"])[0] == "1"
        safe = safe_rel(rel)
        if not safe:
            return self.send_error_json(400, "Path is not allowed.")
        is_plugin = any(safe.startswith(d + "/") for d in PLUGIN_DIRS)
        if not (has_perm(user, "files_view") or (is_plugin and has_perm(user, "plugins_view"))):
            return self.send_error_json(403, "You do not have permission to view files.")
        target = os.path.join(ROOT, *safe.split("/"))
        if not os.path.isfile(target):
            return self.send_error_json(404, "File not found.")
        size = os.path.getsize(target)
        modified = datetime.datetime.fromtimestamp(os.path.getmtime(target), datetime.timezone.utc).replace(microsecond=0).isoformat()
        if raw:
            if size > 120 * 1024 * 1024:
                return self.send_error_json(400, "File is too large to download from the panel.")
            with open(target, "rb") as handle:
                body = handle.read()
            fname = safe.split("/")[-1].replace('"', "")
            return self.send_bytes(body, "application/octet-stream", 200, [
                ("Content-Disposition", f'attachment; filename="{fname}"'),
            ])
        binary = False
        content = ""
        binary_exts = (".jar", ".zip", ".gz", ".png", ".jpg", ".jpeg", ".class", ".bin", ".db", ".sqlite", ".tar")
        if size > 1024 * 1024 or safe.lower().endswith(binary_exts):
            binary = True
        else:
            with open(target, "rb") as handle:
                data = handle.read()
            if b"\x00" in data[:8192]:
                binary = True
            else:
                try:
                    content = data.decode("utf-8")
                except UnicodeDecodeError:
                    binary = True
        return self.send_json({
            "path": safe,
            "size": size,
            "modified": modified,
            "binary": binary,
            "content": content,
            "editable": (not binary) and has_perm(user, "files_edit"),
            "admin": user["role"] == "admin",
        })

    def api_file_save(self, user):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        if not has_perm(user, "files_edit"):
            return self.send_error_json(403, "You do not have permission to edit files.")
        rel = str(data.get("path", "")).strip()
        content = data.get("content")
        if not isinstance(content, str):
            return self.send_error_json(400, "File content is missing.")
        if len(content.encode("utf-8")) > 1024 * 1024:
            return self.send_error_json(400, "File is too large (limit 1 MB).")
        safe = safe_rel(rel)
        if not safe:
            return self.send_error_json(400, "Path is not allowed.")
        target = os.path.join(ROOT, *safe.split("/"))
        if not os.path.isdir(os.path.dirname(target)):
            return self.send_error_json(404, "Parent folder does not exist.")
        if os.path.isdir(target):
            return self.send_error_json(400, "Path is a folder.")
        atomic_write(target, content.encode("utf-8"))
        persist_saved(safe)
        return self.send_json({"ok": True, "path": safe})

    def api_upload(self, query, user):
        rel_dir = (query.get("path") or [""])[0].strip()
        overwrite = (query.get("overwrite") or ["0"])[0] == "1"
        filename = unquote(self.headers.get("X-Filename") or "").strip()
        needed = "plugins_manage" if rel_dir.strip("/") in PLUGIN_DIRS else "files_upload"
        if not has_perm(user, needed):
            self.read_body(4096)
            return self.send_error_json(403, "You do not have permission to upload here.")
        safe_dir = safe_rel(rel_dir)
        if not safe_dir:
            self.read_body(4096)
            return self.send_error_json(400, "Upload folder is not allowed.")
        if not re.fullmatch(r"[^/\\\x00-\x1f]{1,120}", filename) or filename in (".", ".."):
            self.read_body(4096)
            return self.send_error_json(400, "File name is not allowed.")
        target_dir = os.path.join(ROOT, *safe_dir.split("/"))
        if not os.path.isdir(target_dir):
            self.read_body(4096)
            return self.send_error_json(404, "Upload folder does not exist.")
        target = os.path.join(target_dir, filename)
        if os.path.isdir(target):
            self.read_body(4096)
            return self.send_error_json(400, "A folder has that name.")
        if os.path.exists(target) and not overwrite:
            self.read_body(4096)
            return self.send_error_json(409, "A file with that name already exists.")
        try:
            body = self.read_body(UPLOAD_LIMIT)
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        if not body:
            return self.send_error_json(400, "Uploaded file is empty.")
        tmp = target + ".upload." + secrets.token_hex(4)
        with open(tmp, "wb") as handle:
            handle.write(body)
        os.replace(tmp, target)
        rel = safe_dir + "/" + filename
        persist_saved(rel)
        return self.send_json({"ok": True, "path": rel, "size": len(body)})

    def upload_params(self, query):
        path = (query.get("path") or [""])[0].strip()
        filename = (query.get("filename") or [""])[0].strip()
        upload_id = (query.get("id") or [""])[0].strip()
        overwrite = (query.get("overwrite") or ["0"])[0] == "1"
        try:
            total = int((query.get("total") or ["0"])[0])
        except ValueError:
            total = 0
        return path, filename, upload_id, overwrite, total

    def upload_precheck(self, path, filename, upload_id, overwrite, total, user):
        needed = "plugins_manage" if path.strip("/") in PLUGIN_DIRS else "files_upload"
        if not has_perm(user, needed):
            return None, "You do not have permission to upload here."
        safe_dir = safe_rel(path)
        if not safe_dir:
            return None, "Upload folder is not allowed."
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", upload_id or ""):
            return None, "Upload id is not valid."
        if not re.fullmatch(r"[^/\\\x00-\x1f]{1,120}", filename or "") or filename in (".", ".."):
            return None, "File name is not allowed."
        if total < 1 or total > CHUNK_MAX_PARTS:
            return None, "Upload has too many parts."
        target_dir = os.path.join(ROOT, *safe_dir.split("/"))
        if not os.path.isdir(target_dir):
            return None, "Upload folder does not exist."
        target = os.path.join(target_dir, filename)
        if os.path.isdir(target):
            return None, "A folder has that name."
        if os.path.exists(target) and not overwrite:
            return None, "A file with that name already exists."
        return (safe_dir, target_dir, target, os.path.join(UPLOAD_TMP_DIR, upload_id)), None

    def api_upload_chunk(self, query, user):
        path, filename, upload_id, overwrite, total = self.upload_params(query)
        found, error = self.upload_precheck(path, filename, upload_id, overwrite, total, user)
        if error:
            self.discard_body(CHUNK_MAX_REQUEST)
            status = 403 if error.startswith("You do not") else (409 if "already exists" in error else (404 if "does not exist" in error else 400))
            return self.send_error_json(status, error)
        safe_dir, target_dir, target, chunk_dir = found
        try:
            index = int((query.get("index") or ["-1"])[0])
        except ValueError:
            index = -1
        if index < 0 or index >= total:
            self.discard_body(CHUNK_MAX_REQUEST)
            return self.send_error_json(400, "Upload part number is not valid.")
        try:
            body = self.read_body(CHUNK_MAX_REQUEST)
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        if not body:
            return self.send_error_json(400, "Upload part is empty.")
        try:
            os.makedirs(chunk_dir, exist_ok=True)
            atomic_write(os.path.join(chunk_dir, f"{index:04d}.part"), body)
        except OSError as exc:
            return self.send_error_json(500, f"Could not save the upload part: {exc}")
        return self.send_json({"ok": True, "index": index, "total": total, "size": len(body)})

    def api_upload_finish(self, query, user):
        self.discard_body(4096)
        path, filename, upload_id, overwrite, total = self.upload_params(query)
        found, error = self.upload_precheck(path, filename, upload_id, overwrite, total, user)
        if error:
            status = 403 if error.startswith("You do not") else (409 if "already exists" in error else (404 if "does not exist" in error else 400))
            return self.send_error_json(status, error)
        safe_dir, target_dir, target, chunk_dir = found
        if not os.path.isdir(chunk_dir):
            return self.send_error_json(404, "Upload parts were not found. Try the upload again.")
        total_size = 0
        for i in range(total):
            part = os.path.join(chunk_dir, f"{i:04d}.part")
            if not os.path.isfile(part):
                return self.send_error_json(400, f"Upload part {i + 1} is missing. Try again.")
            total_size += os.path.getsize(part)
        if total_size > CHUNK_UPLOAD_LIMIT:
            shutil.rmtree(chunk_dir, ignore_errors=True)
            return self.send_error_json(400, "File is too large (limit 200 MB).")
        tmp = target + ".upload." + secrets.token_hex(4)
        try:
            with open(tmp, "wb") as out:
                for i in range(total):
                    with open(os.path.join(chunk_dir, f"{i:04d}.part"), "rb") as src:
                        shutil.copyfileobj(src, out)
            os.replace(tmp, target)
        except OSError as exc:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except OSError:
                pass
            return self.send_error_json(500, f"Could not finish the upload: {exc}")
        finally:
            shutil.rmtree(chunk_dir, ignore_errors=True)
        rel = safe_dir + "/" + filename
        persist_saved(rel)
        return self.send_json({"ok": True, "path": rel, "size": total_size})

    def api_mkdir(self, user):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        if not (has_perm(user, "files_edit") or has_perm(user, "files_upload")):
            return self.send_error_json(403, "You do not have permission to create folders.")
        safe = safe_rel(str(data.get("path", "")).strip())
        if not safe:
            return self.send_error_json(400, "Path is not allowed.")
        target = os.path.join(ROOT, *safe.split("/"))
        if os.path.exists(target):
            return self.send_error_json(409, "That path already exists.")
        if not os.path.isdir(os.path.dirname(target)):
            return self.send_error_json(404, "Parent folder does not exist.")
        os.makedirs(target, exist_ok=True)
        return self.send_json({"ok": True, "path": safe})

    def api_delete(self, user):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        raw_path = str(data.get("path", "")).strip().replace("\\", "/").strip("/")
        parent = raw_path.rsplit("/", 1)[0] if "/" in raw_path else ""
        needed = "plugins_manage" if parent in PLUGIN_DIRS else "files_delete"
        if not has_perm(user, needed):
            return self.send_error_json(403, "You do not have permission to delete this.")
        safe = safe_rel(str(data.get("path", "")).strip())
        if not safe or safe in ALLOWED_ROOTS:
            return self.send_error_json(400, "This path cannot be deleted.")
        target = os.path.join(ROOT, *safe.split("/"))
        if not os.path.exists(target):
            return self.send_error_json(404, "Path not found.")
        removed = []
        if os.path.isdir(target) and not os.path.islink(target):
            recursive = bool(data.get("recursive"))
            entries = list(os.walk(target))
            if entries and len(entries) > 1 and not recursive:
                return self.send_error_json(400, "Folder is not empty.")
            for root_dir, _, files in entries:
                for name in files:
                    removed.append(os.path.relpath(os.path.join(root_dir, name), ROOT).replace(os.sep, "/"))
            shutil.rmtree(target)
        else:
            removed.append(safe)
            os.remove(target)
        persist_deleted(removed)
        return self.send_json({"ok": True, "removed": len(removed)})

    def api_move(self, user):
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        raw_src = str(data.get("path", "")).strip().replace("\\", "/").strip("/")
        raw_dest = str(data.get("dest", "")).strip().replace("\\", "/").strip("/")
        src = safe_rel(raw_src)
        dest = safe_rel(raw_dest)
        if not src or src in ALLOWED_ROOTS:
            return self.send_error_json(400, "This path cannot be moved.")
        if not dest:
            return self.send_error_json(400, "The destination folder is not allowed.")

        def in_plugins(rel):
            return any(rel == d or rel.startswith(d + "/") for d in PLUGIN_DIRS)

        if in_plugins(src) or in_plugins(dest):
            if not has_perm(user, "plugins_manage"):
                return self.send_error_json(403, "You do not have permission to move plugins.")
        elif not (has_perm(user, "files_edit") or has_perm(user, "plugins_manage")):
            return self.send_error_json(403, "You do not have permission to move files.")
        src_abs = os.path.join(ROOT, *src.split("/"))
        dest_abs = os.path.join(ROOT, *dest.split("/"))
        if not os.path.exists(src_abs):
            return self.send_error_json(404, "The item was not found.")
        if not os.path.isdir(dest_abs):
            return self.send_error_json(404, "The destination folder was not found.")
        if dest == src or dest.startswith(src + "/"):
            return self.send_error_json(400, "A folder cannot be moved inside itself.")
        name = src.rsplit("/", 1)[-1]
        new_rel = dest + "/" + name
        if new_rel == src:
            return self.send_error_json(400, "The item is already in that folder.")
        target = safe_rel(new_rel)
        if not target or target in ALLOWED_ROOTS:
            return self.send_error_json(400, "The destination path is not allowed.")
        target_abs = os.path.join(ROOT, *target.split("/"))
        if os.path.exists(target_abs):
            return self.send_error_json(409, "A file or folder with that name already exists in the destination.")
        old_rels = []
        new_rels = []
        if os.path.isdir(src_abs) and not os.path.islink(src_abs):
            for root_dir, _, files in os.walk(src_abs):
                for fname in files:
                    old_path = os.path.join(root_dir, fname)
                    rel_part = os.path.relpath(old_path, src_abs).replace(os.sep, "/")
                    old_rels.append(os.path.relpath(old_path, ROOT).replace(os.sep, "/"))
                    new_rels.append(target + "/" + rel_part)
        else:
            old_rels.append(src)
            new_rels.append(target)
        try:
            os.makedirs(os.path.dirname(target_abs), exist_ok=True)
            shutil.move(src_abs, target_abs)
        except OSError as exc:
            return self.send_error_json(500, f"Could not move the item: {exc}")
        persist_move(old_rels, new_rels)
        return self.send_json({"ok": True, "path": src, "dest": target})

    # ---------------- users & permissions (admin only)
    def api_users(self, user):
        if user["role"] != "admin":
            return self.send_error_json(403, "Only the admin can manage users.")
        with LOCK:
            records = load_users()["users"]
            items = []
            for record in records.values():
                items.append({
                    "username": record["username"],
                    "role": record.get("role", "user"),
                    "perms": user_perms(record),
                    "created": record.get("created"),
                })
        items.sort(key=lambda r: (r["role"] != "admin", r["username"].lower()))
        return self.send_json({"users": items, "all_perms": ALL_PERMS})

    def api_user_create(self, user):
        if user["role"] != "admin":
            self.read_body(4096)
            return self.send_error_json(403, "Only the admin can add users.")
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        perms = normalize_perms(data.get("perms"))
        if not re.fullmatch(r"[A-Za-z0-9_]{3,16}", username):
            return self.send_error_json(400, "Username must be 3 to 16 letters, numbers or _.")
        if len(password) < 6:
            return self.send_error_json(400, "Password must have at least 6 characters.")
        if len(password) > 128:
            return self.send_error_json(400, "Password is too long.")
        key = username.lower()
        with LOCK:
            data_users = load_users()
            if key in data_users["users"]:
                return self.send_error_json(409, "That username already exists.")
            salt = secrets.token_hex(16)
            record = {
                "username": username,
                "role": "user",
                "perms": perms,
                "salt": salt,
                "hash": hash_password(password, salt),
                "created": utc_now(),
            }
            data_users["users"][key] = record
            save_users(data_users)
        return self.send_json({
            "ok": True,
            "username": record["username"],
            "role": "user",
            "perms": perms,
            "created": record["created"],
        })

    def api_user_perms(self, user):
        if user["role"] != "admin":
            self.read_body(4096)
            return self.send_error_json(403, "Only the admin can change permissions.")
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        target = str(data.get("username", "")).strip().lower()
        perms = normalize_perms(data.get("perms"))
        with LOCK:
            data_users = load_users()
            record = data_users["users"].get(target)
            if not record:
                return self.send_error_json(404, "User not found.")
            if record.get("role") == "admin":
                return self.send_error_json(400, "The admin account always has all permissions.")
            record["perms"] = perms
            save_users(data_users)
        return self.send_json({"ok": True, "username": record["username"], "perms": perms})

    def api_user_delete(self, user):
        if user["role"] != "admin":
            self.read_body(4096)
            return self.send_error_json(403, "Only the admin can delete users.")
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_error_json(400, str(exc))
        target = str(data.get("username", "")).strip().lower()
        with LOCK:
            data_users = load_users()
            record = data_users["users"].get(target)
            if not record:
                return self.send_error_json(404, "User not found.")
            if record.get("role") == "admin" or target == user["username"].lower():
                return self.send_error_json(400, "The admin account cannot be deleted.")
            del data_users["users"][target]
            save_users(data_users)
            for token, session in list(SESSIONS.items()):
                if session.get("username") == target:
                    SESSIONS.pop(token, None)
        return self.send_json({"ok": True, "username": record["username"]})


def main():
    os.makedirs(STORE_DIR, exist_ok=True)
    os.makedirs(FILES_STORE, exist_ok=True)
    seed_admin()
    threading.Thread(target=server_version.prefetch, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[panel] SleepyPanel listening on http://{HOST}:{PORT} (root {ROOT}, store {STORE_DIR})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
