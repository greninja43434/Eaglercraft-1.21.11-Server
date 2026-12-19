#!/usr/bin/env python3
"""Restart the server workflow when it is down.

Reads the server workflow runs and the published status from GitHub.
If no server run is active and the status is offline or older than 5 minutes,
it asks GitHub to start a new server run.
"""
import datetime
import json
import os
import sys
import urllib.error
import urllib.request

REPO = os.environ.get("REPO", "")
TOKEN = os.environ.get("GH_TOKEN", "")
DRY_RUN = os.environ.get("WATCHDOG_DRY_RUN", "") == "1"
API = f"https://api.github.com/repos/{REPO}"
ACTIVE_STATES = {"in_progress", "queued", "waiting", "requested", "pending"}
STALE_SECONDS = 300


def request(url, method="GET", data=None, accept="application/vnd.github+json"):
    req = urllib.request.Request(url, method=method, data=data)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Accept", accept)
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("User-Agent", "eaglercraft-watchdog")
    with urllib.request.urlopen(req, timeout=20) as res:
        return res.read()


def active_runs():
    raw = request(f"{API}/actions/workflows/public-server.yml/runs?per_page=10")
    runs = json.loads(raw.decode("utf-8")).get("workflow_runs", [])
    return sum(1 for r in runs if r.get("status") in ACTIVE_STATES)


def status_state():
    try:
        raw = request(f"{API}/contents/address.json?ref=status", accept="application/vnd.github.raw+json")
        data = json.loads(raw.decode("utf-8"))
    except (urllib.error.URLError, ValueError, OSError):
        return "unknown", 10**6
    state = str(data.get("state") or "unknown").lower()
    age = 10**6
    try:
        stamp = datetime.datetime.fromisoformat(str(data.get("updated_at", "")).replace("Z", "+00:00"))
        age = (datetime.datetime.now(datetime.timezone.utc) - stamp).total_seconds()
    except ValueError:
        pass
    return state, int(age)


def main():
    if not REPO or not TOKEN:
        print("REPO or GH_TOKEN is missing.")
        return 0
    active = active_runs()
    print(f"Active server runs: {active}")
    if active:
        print("A server run is already active. Nothing to do.")
        return 0
    state, age = status_state()
    print(f"Published status: {state}, age {age} s")
    if state == "online" and age <= STALE_SECONDS:
        print("Server status is online and fresh. Nothing to do.")
        return 0
    print("Server is down or stale. Starting a new run.")
    if DRY_RUN:
        print("Dry run: would start a new server run.")
        return 0
    request(
        f"{API}/actions/workflows/public-server.yml/dispatches",
        method="POST",
        data=json.dumps({"ref": "main"}).encode("utf-8"),
    )
    print("New server run requested.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
