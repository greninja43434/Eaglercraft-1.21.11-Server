# Eaglercraft-1.21.11-Server
Eaglercraft 1.21.11 Server with TuffXPlus and all of the Via* plugins. Supports Minecraft 1.5.2-1.21.11.

## Run it on GitHub (no PC needed)
The `Public Server` workflow (`.github/workflows/public-server.yml`) starts Velocity, NanoLimbo and Paper on a GitHub-hosted runner.

- Start it by hand: Actions -> **Public Server** -> **Run workflow**.
- It also starts on a push to `main`. Each run stops cleanly after 5 hours 40 minutes (before the GitHub 6-hour job limit) and starts the next run at once.
- A watchdog workflow (`.github/workflows/watchdog.yml`) checks every 5 minutes. If no run is active and the status is offline or older than 5 minutes, it starts a new run.
- The runner is a GitHub-hosted `ubuntu-latest` machine for public repositories: 4 vCPU, 16 GB RAM, 14 GB SSD.
- Java memory limits: Paper `-Xms4G -Xmx10G`, Velocity `-Xms256M -Xmx1G`, NanoLimbo `-Xms128M -Xmx512M` (max 11.5 GB of the 16 GB, the rest stays for the OS and JVM overhead).
- The supervisor (`startup.sh`) starts each server again if it crashes, and accepts Start / Stop / Restart from the panel for one server at a time.

## Get the public address
- Open the `status` branch: `address.txt` (also `address.json`). It updates every minute.
- The newest addresses are also in the job summary of each run.
- `address.txt` shows STARTING while the server boots and OFFLINE after it stops, so an old address is never shown as current.
- The Java address changes when the free Pinggy tunnel reconnects (about every 60 minutes). The Cloudflare HTTPS link can change when its quick tunnel restarts.

## How to join
- **Minecraft Java Edition 1.7 - 1.21.11**: add the server with the Java address from `address.txt` (host:port).
- **Browser (Eaglercraft)**: open the HTTPS URL from `address.txt`, click WASM or JS, then join.
- First join: `/register <password> <password>`, then `/login <password>`.
- Each run checks the public Java address with a real login bot (`scripts/login_test.js`). The result is in `address.json` under `checks.public_java_login_test`.

## Control panel (SleepyPanel)
- Open `panel_url` from `address.txt` or `address.json`. The panel runs on the same GitHub runner as the server and is published through its own Cloudflare HTTPS tunnel.
- Login and Register pages are on the panel. The admin account is `sleepyroyt`. Its password hash is in `scripts/panel.py`; to change it, add a repository secret `PANEL_ADMIN_PASSWORD` (Settings -> Secrets and variables -> Actions).
- The panel uses a Pterodactyl-style layout: dark sidebar with Console, Files, Plugins and (for the admin) Users. The Console tab has a card for each server (Survival / Paper, Proxy / Velocity, Auth / NanoLimbo) with its own state, CPU and memory use. Pick a server to see its log, live stats, charts and console. Start, Restart and Stop buttons sit right above the console and control only the selected server. The right side shows address, uptime, CPU, memory, disk and network use, with CPU, memory and network charts below the console.
- The admin can add a user directly in **Users** (username, password, permissions) with the **Add user** form. People can also register with a username on the login page; a new account has no permissions until the admin opens **Users** and ticks its permissions: view console, send commands, start/stop servers, view files, edit files, upload files, delete files, view plugins, upload/delete plugins. Changes apply at once, and the admin can delete accounts there.
- **Versions** (permission `versions_manage`, admin by default): pick the Survival server software (Paper, Purpur or Folia) and Minecraft version from live lists. Install stops only the Survival server, deletes `server/plugins`, `server/logs`, `server/versions`, all world folders, `server/bukkit.yml` and `server/server.jar`, then downloads and starts the new jar. `server/config` and `server/server.properties` stay until a person deletes them. The choice is saved to `panel-data` and the old world backup is cleared so it does not return. The Proxy and Auth servers are fixed.
- Panel accounts, uploaded/edited files and the nLogin account database (`velocity/plugins/nlogin/nlogin.db`) are saved to the `panel-data` branch and restored on the next run.
- A new plugin jar loads when the server next starts. Run the workflow by hand in Actions to load it early.
- Panel files are not world backups. See the **World saving** section.

## Fixed playit.gg address (optional, free plan)
- Add a repository secret `PLAYIT_SECRET_KEY` (GitHub: Settings -> Secrets and variables -> Actions -> New repository secret) to turn this on. Without the secret nothing changes: Pinggy and Cloudflare still run as before.
- Get the key from a free playit.gg account (playit.gg -> download the agent -> run it once -> open the claim link while logged in -> approve it). The agent's `playit.toml` contains the 64-character secret key.
- When the secret is present, `scripts/public-server.sh` runs the playit.gg agent and `scripts/playit.py` finds or creates one raw TCP tunnel from the playit.gg account to `127.0.0.1:25567`. The address looks like `name.gl.at.ply.gg:12345`. It stays the same across runs because it belongs to the playit.gg account, not the runner.
- That one address and port carry both: Minecraft Java (raw TCP) and the browser Eaglercraft client (`http://name.gl.at.ply.gg:12345/`, click JS or WASM; WebSocket uses `ws://` on the same address).
- The free playit.gg tunnel is plain HTTP, not HTTPS. The browser link is therefore `http://...`, not `https://...`. If playit.gg setup fails or the secret is wrong, the server falls back to Pinggy and Cloudflare automatically.

## World saving
- The Paper world (`world`, `world_nether`, `world_the_end`) and the server access files (`ops.json`, `whitelist.json`, `banned-players.json`, `banned-ips.json`, `usercache.json`) are saved to the `world-data` branch as `world-data.tar.gz` (one snapshot, replaced on each save). This keeps operators (OP) and bans after a restart or IP change.
- It is saved every 5 minutes while the server runs (Paper runs `save-off`, `save-all flush`, then `save-on` around the copy), and on clean stop (runtime limit, cancel or stop signal).
- On the next run it is restored before Paper starts, so builds survive restarts.
- If the job crashes, the last 5-minute save is restored. Up to 5 minutes of building can be lost after a crash.
- Large worlds take longer to save and may hit the 120 second push timeout; check the job log for `Saved the world to the 'world-data' branch`.

## Fixed Vercel address (always the same link)
- Open `https://eaglercraft-panel.vercel.app/` (Vercel project `eaglercraft-panel`). The link never changes.
- The Vercel function (`vercel/api/[...path].js`) reads the current live panel link from the `status` branch and forwards requests to it. Login, console, files and plugin uploads work from the fixed link while the server is online.
- The top status bar (`vercel/status-bar.js`) shows the current Java IP, browser link and live panel link every 8 seconds, and marks a new panel link with `NEW`.
- When the server is starting, offline or stopped, the Vercel link shows the true state and reloads itself when the panel is reachable again. If the status is not updated for 4 minutes, the Vercel link shows STOPPED instead of an old ONLINE status.
- Vercel limits request bodies to 4.5 MB. The panel sends files larger than 2 MB in 2 MB parts, so uploads up to 200 MB work through the fixed Vercel link. Files above 200 MB are rejected.
- Files has an **Upload folder** button. Pick a folder in the file picker; the panel creates the folders and uploads every file inside while keeping the folder structure.
- Files has a **Move** button on each file and folder. Pick a new folder in the panel to move the item there, for example from an uploaded folder to the main server folder or to `server/plugins`. Moves are saved to `panel-data`.

## Limits to know
- A GitHub Actions job stops after 6 hours at most. Each run stops itself cleanly at 5 hours 40 minutes and asks GitHub to start the next run, so the server is down only while the new job boots (about 1 to 2 minutes). The watchdog closes longer gaps within 5 minutes.
- World changes are saved every 5 minutes and on clean stop to the `world-data` branch, and restored on the next run. A crash can lose up to 5 minutes.
- Pinggy free tunnels last 60 minutes and then get a new address. `address.txt` updates automatically.
- GitHub Actions and free tunnel services are not meant for permanent public game hosting. GitHub may limit or disable the workflow, and free relays can be slow or drop connections.

## Local run (optional)
Run `bash startup.sh` with Java 21. It needs `limbo/server.jar` (NanoLimbo 1.12.0) and `server/server.jar` (Paper 1.21.11); `scripts/public-server.sh` downloads both when they are missing.
