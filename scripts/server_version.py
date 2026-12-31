#!/usr/bin/env python3
"""List, resolve and download Minecraft server software (Paper, Purpur, Folia).

Used by the panel Versions tab and by public-server.sh at boot.
"""
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile

USER_AGENT = "eagler-panel-version/1.0"
RELEASE_RE = re.compile(r"^\d+(?:\.\d+)+$")
CACHE_TTL = 600

SOFTWARE = {
    "paper": {
        "name": "Paper",
        "note": "Fast plugin server. Works with the Eaglercraft proxy and plugins.",
    },
    "purpur": {
        "name": "Purpur",
        "note": "Paper fork with extra setting options. Same plugins and config folder as Paper.",
    },
    "folia": {
        "name": "Folia",
        "note": "Paper fork with multithreaded regions. Many plugins do not support Folia.",
    },
}

FALLBACK_VERSIONS = {
    "paper": ["1.21.11", "1.21.10", "1.21.8", "1.21.4", "1.21.1", "1.20.6", "1.20.4", "1.20.1", "1.20", "1.19.4", "1.18.2", "1.16.5", "1.12.2"],
    "purpur": ["1.21.11", "1.21.10", "1.21.8", "1.21.4", "1.21.1", "1.20.6", "1.20.4", "1.20.1", "1.20", "1.19.4", "1.18.2", "1.16.5"],
    "folia": ["1.21.11", "1.21.8", "1.21.6", "1.21.5", "1.21.4", "1.20.6", "1.20.4", "1.20.1", "1.19.4"],
}

DEFAULT = {"software": "paper", "version": "1.21.11"}

_VERSION_CACHE = {}
_CACHE_LOCK = threading.Lock()


def software_name(software):
    return SOFTWARE.get(software, {}).get("name", str(software).title())


def display_name(software, version):
    return f"{software_name(software)} {version}"


def selection_display(selection):
    if not isinstance(selection, dict):
        selection = DEFAULT
    return display_name(selection.get("software", DEFAULT["software"]), selection.get("version", DEFAULT["version"]))


def _get_json(url, timeout=20):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def _version_sort_key(version):
    parts = []
    for piece in str(version).split("."):
        try:
            parts.append(int(piece))
        except ValueError:
            parts.append(0)
    return tuple(parts)


def _sort_versions(versions):
    cleaned = {str(v) for v in versions if RELEASE_RE.fullmatch(str(v))}
    return sorted(cleaned, key=_version_sort_key, reverse=True)


def _fetch_versions(software):
    if software in ("paper", "folia"):
        data = _get_json(f"https://fill.papermc.io/v3/projects/{software}", timeout=12)
        groups = data.get("versions") if isinstance(data, dict) else None
        if isinstance(groups, dict):
            values = []
            for group in groups.values():
                if isinstance(group, list):
                    values.extend(group)
            return _sort_versions(values)
        if isinstance(groups, list):
            return _sort_versions(groups)
    elif software == "purpur":
        data = _get_json("https://api.purpurmc.org/v2/purpur", timeout=12)
        versions = data.get("versions") if isinstance(data, dict) else None
        if isinstance(versions, list):
            return _sort_versions(versions)
    raise ValueError("No version list in the API response.")


def list_versions(software, refresh=False):
    """Return release versions for the software, newest first."""
    software = str(software or "").strip().lower()
    if software not in SOFTWARE:
        raise ValueError("Unknown server software.")
    now = time.time()
    if not refresh:
        with _CACHE_LOCK:
            cached = _VERSION_CACHE.get(software)
        if cached and now - cached["at"] < CACHE_TTL:
            return list(cached["versions"])
    try:
        versions = _fetch_versions(software)
        if not versions:
            raise ValueError("Empty version list.")
    except Exception:  # noqa: BLE001
        with _CACHE_LOCK:
            cached = _VERSION_CACHE.get(software)
        if cached:
            return list(cached["versions"])
        return list(FALLBACK_VERSIONS.get(software, []))
    with _CACHE_LOCK:
        _VERSION_CACHE[software] = {"at": now, "versions": versions}
    return list(versions)


def fast_versions(software):
    """Return versions without blocking a panel request. Refresh in background if stale."""
    software = str(software or "").strip().lower()
    if software not in SOFTWARE:
        raise ValueError("Unknown server software.")
    now = time.time()
    with _CACHE_LOCK:
        cached = _VERSION_CACHE.get(software)
    if cached and now - cached["at"] < CACHE_TTL:
        return list(cached["versions"])
    threading.Thread(target=list_versions, args=(software,), daemon=True).start()
    if cached:
        return list(cached["versions"])
    return list(FALLBACK_VERSIONS.get(software, []))


def prefetch():
    """Warm the version cache in the background."""
    for key in SOFTWARE:
        try:
            list_versions(key)
        except Exception:  # noqa: BLE001
            pass


def _paper_download_url(project, version):
    data = _get_json(
        f"https://fill.papermc.io/v3/projects/{project}/versions/{version}/builds",
        timeout=20,
    )
    builds = data if isinstance(data, list) else []
    if not builds:
        raise ValueError(f"No {software_name(project)} build found for version {version}.")
    chosen = None
    for build in builds:
        if isinstance(build, dict) and build.get("channel") == "STABLE":
            chosen = build
            break
    if chosen is None:
        chosen = builds[0]
    downloads = chosen.get("downloads") if isinstance(chosen, dict) else None
    entry = downloads.get("server:default") if isinstance(downloads, dict) else None
    url = entry.get("url") if isinstance(entry, dict) else None
    if not url or not str(url).startswith("https://"):
        raise ValueError("The API did not return a download link.")
    return str(url)


def download_url(software, version):
    software = str(software or "").strip().lower()
    version = str(version or "").strip()
    if software not in SOFTWARE:
        raise ValueError("Unknown server software.")
    if not RELEASE_RE.fullmatch(version):
        raise ValueError("Invalid Minecraft version.")
    if software in ("paper", "folia"):
        return _paper_download_url(software, version)
    if software == "purpur":
        latest = _get_json(f"https://api.purpurmc.org/v2/purpur/{version}/latest", timeout=20)
        if isinstance(latest, dict) and latest.get("result") not in (None, "SUCCESS"):
            raise ValueError(f"The latest Purpur build for {version} did not succeed.")
        return f"https://api.purpurmc.org/v2/purpur/{version}/latest/download"
    raise ValueError("Unknown server software.")


def is_valid_jar(path):
    try:
        if os.path.getsize(path) < 1000000:
            return False
        if not zipfile.is_zipfile(path):
            return False
        with zipfile.ZipFile(path) as jar:
            names = jar.namelist()
        return "META-INF/MANIFEST.MF" in names or any(n.endswith(".class") for n in names)
    except Exception:  # noqa: BLE001
        return False


def download(software, version, dest):
    """Download a server jar to dest. The jar is checked before it replaces dest."""
    url = download_url(software, version)
    os.makedirs(os.path.dirname(os.path.abspath(dest)), exist_ok=True)
    part = dest + ".download"
    try:
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(request, timeout=120) as response, open(part, "wb") as handle:
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                handle.write(chunk)
        if not os.path.isfile(part) or not is_valid_jar(part):
            raise ValueError("The downloaded file is not a valid server jar.")
        os.replace(part, dest)
    except Exception:
        try:
            if os.path.exists(part):
                os.remove(part)
        except OSError:
            pass
        raise
    return dest


def load_selection(path):
    data = None
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except Exception:  # noqa: BLE001
        data = None
    if isinstance(data, dict):
        software = str(data.get("software") or "").strip().lower()
        version = str(data.get("version") or "").strip()
        if software in SOFTWARE and RELEASE_RE.fullmatch(version):
            return {
                "software": software,
                "version": version,
                "updated_at": data.get("updated_at"),
            }
    return {"software": DEFAULT["software"], "version": DEFAULT["version"], "updated_at": None}


def save_selection(path, software, version):
    software = str(software or "").strip().lower()
    version = str(version or "").strip()
    if software not in SOFTWARE:
        raise ValueError("Unknown server software.")
    if not RELEASE_RE.fullmatch(version):
        raise ValueError("Invalid Minecraft version.")
    data = {
        "software": software,
        "version": version,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="selection-", dir=os.path.dirname(os.path.abspath(path)))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
            handle.write("\n")
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return data


def ensure(server_dir, selection_path, stamp_path):
    """Make server/server.jar match the saved selection. Returns the selection."""
    selection = load_selection(selection_path)
    jar = os.path.join(server_dir, "server.jar")
    stamp = None
    try:
        with open(stamp_path, encoding="utf-8") as handle:
            stamp = json.load(handle)
    except Exception:  # noqa: BLE001
        stamp = None
    matches = (
        os.path.isfile(jar)
        and isinstance(stamp, dict)
        and stamp.get("software") == selection["software"]
        and stamp.get("version") == selection["version"]
        and os.path.getsize(jar) > 1000000
    )
    if matches:
        print(f"Server software: {display_name(selection['software'], selection['version'])} (already installed)")
        return selection
    print(f"Downloading {display_name(selection['software'], selection['version'])}...", flush=True)
    download(selection["software"], selection["version"], jar)
    try:
        os.makedirs(os.path.dirname(os.path.abspath(stamp_path)), exist_ok=True)
        with open(stamp_path, "w", encoding="utf-8") as handle:
            json.dump({"software": selection["software"], "version": selection["version"]}, handle)
    except OSError:
        pass
    print(f"Server software: {display_name(selection['software'], selection['version'])} (installed)")
    return selection


def main():
    if len(sys.argv) < 2:
        print("usage: server_version.py ensure <server_dir> <selection_json> <stamp_file>")
        print("       server_version.py versions <software>")
        print("       server_version.py download <software> <version> <dest>")
        print("       server_version.py display <selection_json>")
        return 2
    command = sys.argv[1]
    try:
        if command == "ensure" and len(sys.argv) == 5:
            ensure(sys.argv[2], sys.argv[3], sys.argv[4])
            return 0
        if command == "versions" and len(sys.argv) == 3:
            print("\n".join(list_versions(sys.argv[2])))
            return 0
        if command == "download" and len(sys.argv) == 5:
            download(sys.argv[2], sys.argv[3], sys.argv[4])
            print("downloaded", display_name(sys.argv[2], sys.argv[3]))
            return 0
        if command == "display" and len(sys.argv) == 3:
            print(selection_display(load_selection(sys.argv[2])))
            return 0
    except Exception as exc:  # noqa: BLE001
        print(f"server_version error: {exc}", file=sys.stderr)
        return 1
    print("bad arguments")
    return 2


if __name__ == "__main__":
    sys.exit(main())
