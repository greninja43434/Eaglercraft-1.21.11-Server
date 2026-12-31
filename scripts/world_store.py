#!/usr/bin/env python3
"""Backup and restore Paper world folders and server access files (ops, whitelist, bans)."""
import io
import os
import shutil
import sys
import tarfile
import tempfile

RESET_MARKER = "WORLD_RESET"

# Small server files that must survive restarts (operators, whitelist, bans).
EXTRA_FILES = (
    "ops.json",
    "whitelist.json",
    "banned-players.json",
    "banned-ips.json",
    "usercache.json",
)


def world_dirs(server_dir):
    """Return names of immediate sub folders in server_dir that are worlds."""
    found = []
    try:
        for name in sorted(os.listdir(server_dir)):
            path = os.path.join(server_dir, name)
            if os.path.isdir(path) and os.path.isfile(os.path.join(path, "level.dat")):
                found.append(name)
    except OSError:
        pass
    return found


def configured_level(server_dir):
    try:
        with open(os.path.join(server_dir, "server.properties"), encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith("level-name="):
                    name = line.split("=", 1)[1].strip()
                    if name and "/" not in name and name not in (".", ".."):
                        return name
    except OSError:
        pass
    return "world"


def world_folders(server_dir):
    """Return all world folder names in server_dir (level.dat or level-name based)."""
    names = set(world_dirs(server_dir))
    level = configured_level(server_dir)
    wanted = (level, level + "_nether", level + "_the_end", "world", "world_nether", "world_the_end")
    try:
        for entry in os.listdir(server_dir):
            if entry in wanted and os.path.isdir(os.path.join(server_dir, entry)):
                names.add(entry)
    except OSError:
        pass
    return sorted(names)


def backup(server_dir, out_tar):
    worlds = world_dirs(server_dir)
    if not worlds:
        print("no world folders found in", server_dir)
        return 1
    os.makedirs(os.path.dirname(os.path.abspath(out_tar)), exist_ok=True)
    tmp_tar = out_tar + ".part"
    extras = []
    with tarfile.open(tmp_tar, "w:gz", compresslevel=6) as tar:
        for name in worlds:
            tar.add(os.path.join(server_dir, name), arcname=name)
        for name in EXTRA_FILES:
            path = os.path.join(server_dir, name)
            if os.path.isfile(path):
                tar.add(path, arcname=name)
                extras.append(name)
    os.replace(tmp_tar, out_tar)
    print("world backup:", ", ".join(worlds))
    if extras:
        print("server files backup:", ", ".join(extras))
    return 0


def safe_name(name):
    name = name.replace("\\", "/").strip("/")
    if not name or name in (".", "..") or "/" in name:
        return None
    return name


def clear(out_tar):
    """Write a reset archive so the next run does not restore old worlds."""
    os.makedirs(os.path.dirname(os.path.abspath(out_tar)), exist_ok=True)
    data = b"World folders were deleted on a server version change.\n"
    with tarfile.open(out_tar, "w:gz") as tar:
        info = tarfile.TarInfo(RESET_MARKER)
        info.size = len(data)
        tar.addfile(info, io.BytesIO(data))
    return 0


def restore(server_dir, tar_path):
    tmp = tempfile.mkdtemp()
    try:
        with tarfile.open(tar_path, "r:gz") as tar:
            members = tar.getmembers()
            for m in members:
                clean = m.name.lstrip("./")
                parts = clean.split("/")
                if m.name.startswith("/") or ".." in parts:
                    print("unsafe path in world archive:", m.name)
                    return 1
            try:
                tar.extractall(tmp, filter="data")
            except TypeError:
                tar.extractall(tmp)
        if os.path.isfile(os.path.join(tmp, RESET_MARKER)):
            removed = []
            for name in world_folders(server_dir):
                safe = safe_name(name)
                if not safe:
                    continue
                path = os.path.join(server_dir, safe)
                if os.path.isdir(path):
                    shutil.rmtree(path)
                    removed.append(safe)
            print("world reset: old worlds removed" + (": " + ", ".join(removed) if removed else ""))
            return 0
        restored = []
        restored_files = []
        for name in sorted(os.listdir(tmp)):
            src = os.path.join(tmp, name)
            if os.path.isdir(src):
                if not os.path.isfile(os.path.join(src, "level.dat")):
                    continue
                safe = safe_name(name)
                if not safe:
                    continue
                dst = os.path.join(server_dir, safe)
                if os.path.isdir(dst):
                    shutil.rmtree(dst)
                shutil.move(src, dst)
                restored.append(safe)
            elif os.path.isfile(src) and name in EXTRA_FILES:
                safe = safe_name(name)
                if not safe:
                    continue
                dst = os.path.join(server_dir, safe)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst)
                restored_files.append(safe)
        if restored_files:
            print("server files restored:", ", ".join(restored_files))
        if not restored:
            print("world archive has no world folders")
            return 1
        print("world restored:", ", ".join(restored))
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    if len(sys.argv) < 2:
        print("usage: world_store.py backup <server_dir> <out_tar> | restore <server_dir> <tar> | clear <out_tar>")
        return 2
    command = sys.argv[1]
    try:
        if command == "backup" and len(sys.argv) == 4:
            return backup(sys.argv[2], sys.argv[3])
        if command == "restore" and len(sys.argv) == 4:
            return restore(sys.argv[2], sys.argv[3])
        if command == "clear" and len(sys.argv) == 3:
            return clear(sys.argv[2])
    except (OSError, tarfile.TarError) as exc:
        print("world_store error:", exc)
        return 1
    print("bad arguments")
    return 2


if __name__ == "__main__":
    sys.exit(main())
