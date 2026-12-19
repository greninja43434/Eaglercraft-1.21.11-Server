# Eaglercraft-1.21.11-Server
Eaglercraft 1.21.11 Server with TuffXPlus and all of the Via* plugins. Supports Minecraft 1.5.2-1.21.11.

## Run it on GitHub (no PC needed)
The `Public Server` workflow (`.github/workflows/public-server.yml`) starts Velocity, NanoLimbo and Paper on a GitHub-hosted runner.

- Start it by hand: Actions -> **Public Server** -> **Run workflow**.
- It also starts on a push to `main` and restarts on a schedule about every 5 hours.
- The runner is a GitHub-hosted `ubuntu-latest` machine for public repositories: 4 vCPU, 16 GB RAM, 14 GB SSD.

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

## Limits to know
- A GitHub Actions job stops after 6 hours. The schedule starts a new run about every 5 hours.
- World changes are not saved between runs. Each run makes a new world.
- Pinggy free tunnels last 60 minutes and then get a new address. `address.txt` updates automatically.
- GitHub Actions and free tunnel services are not meant for permanent public game hosting. GitHub may limit or disable the workflow, and free relays can be slow or drop connections.

## Local run (optional)
Run `bash startup.sh` with Java 21. It needs `limbo/server.jar` (NanoLimbo 1.12.0) and `server/server.jar` (Paper 1.21.11); `scripts/public-server.sh` downloads both when they are missing.
