#!/usr/bin/env python3
"""Backup and restore panel accounts, panel-edited files and the nLogin database."""
import json
import os
import shutil
import sqlite3
import sys
import tarfile
import tempfile

ALLOWED_ROOTS = ("server", "velocity", "limbo")


def safe_rel(rel):
    rel = (rel or "").replace("\\", "/").strip("/")
    if not rel:
        return None
    parts = rel.split("/")
    if any(p in ("", ".", "..") for p in parts) or parts[0] not in ALLOWED_ROOTS:
        return None
    return rel


def backup(store_dir, nlogin_db, out_tar):
    tmp = tempfile.mkdtemp()
    try:
        stage = os.path.join(tmp, "stage")
        os.makedirs(stage, exist_ok=True)
        for name in ("users.json", "deleted.json", "revision", "server-selection.json"):
            path = os.path.join(store_dir, name)
            if os.path.isfile(path):
                shutil.copy2(path, os.path.join(stage, name))
        files = os.path.join(store_dir, "files")
        if os.path.isdir(files):
            shutil.copytree(files, os.path.join(stage, "files"))
        if nlogin_db and os.path.isfile(nlogin_db):
            dst_path = os.path.join(stage, "nlogin.db")
            src = sqlite3.connect(f"file:{nlogin_db}?mode=ro", uri=True, timeout=5)
            dst = sqlite3.connect(dst_path)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
        os.makedirs(os.path.dirname(os.path.abspath(out_tar)), exist_ok=True)
        with tarfile.open(out_tar, "w:gz") as tar:
            for name in sorted(os.listdir(stage)):
                tar.add(os.path.join(stage, name), arcname=name)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def restore(repo_root, store_dir, tar_path):
    tmp = tempfile.mkdtemp()
    try:
        with tarfile.open(tar_path, "r:gz") as tar:
            try:
                tar.extractall(tmp, filter="data")
            except TypeError:
                tar.extractall(tmp)
        os.makedirs(store_dir, exist_ok=True)
        for name in ("users.json", "deleted.json", "revision", "server-selection.json"):
            path = os.path.join(tmp, name)
            if os.path.isfile(path):
                shutil.copy2(path, os.path.join(store_dir, name))
        files = os.path.join(tmp, "files")
        if os.path.isdir(files):
            shutil.copytree(files, os.path.join(store_dir, "files"), dirs_exist_ok=True)
            for root_dir, _, names in os.walk(files):
                for name in names:
                    rel = safe_rel(os.path.relpath(os.path.join(root_dir, name), files).replace(os.sep, "/"))
                    if not rel:
                        continue
                    dst = os.path.join(repo_root, *rel.split("/"))
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    shutil.copy2(os.path.join(root_dir, name), dst)
        nlogin = os.path.join(tmp, "nlogin.db")
        if os.path.isfile(nlogin):
            dst = os.path.join(repo_root, "velocity", "plugins", "nlogin", "nlogin.db")
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(nlogin, dst)
        deleted = os.path.join(tmp, "deleted.json")
        if os.path.isfile(deleted):
            try:
                rels = json.load(open(deleted, encoding="utf-8"))
            except Exception:  # noqa: BLE001
                rels = []
            for rel in rels:
                rel = safe_rel(rel)
                if not rel:
                    continue
                path = os.path.join(repo_root, *rel.split("/"))
                if os.path.isfile(path):
                    os.remove(path)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    if len(sys.argv) < 2:
        print("usage: panel_store.py backup <store_dir> <nlogin_db> <out_tar> | restore <repo_root> <store_dir> <tar>")
        return 2
    command = sys.argv[1]
    if command == "backup" and len(sys.argv) == 5:
        backup(sys.argv[2], sys.argv[3], sys.argv[4])
        return 0
    if command == "restore" and len(sys.argv) == 5:
        restore(sys.argv[2], sys.argv[3], sys.argv[4])
        return 0
    print("bad arguments")
    return 2


if __name__ == "__main__":
    sys.exit(main())
