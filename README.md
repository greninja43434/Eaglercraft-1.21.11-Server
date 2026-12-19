# Eaglercraft-1.21.11-Server
Eaglercraft 1.21.11 Server with TuffXPlus and all of the Via* plugins. Supports Minecraft 1.5.2-1.21.11.

## Run it on GitHub (no PC needed)
The `Public Server` workflow (`.github/workflows/public-server.yml`) starts Velocity, NanoLimbo and Paper on a GitHub-hosted runner.

- Start it by hand: Actions -> **Public Server** -> **Run workflow**.
- It also starts on a push to `main` and restarts on a schedule about every 5 hours.
- The runner is a GitHub-hosted `ubuntu-latest` machine for public repositories: 4 vCPU, 16 GB RAM, 14 GB SSD.

## Get the public address
- Open the `status` branch: [address.txt](../../blob/status/address.txt) (also `address.json`).
- The newest addresses are also in the job summary of each run.
- Addresses change when a free tunnel reconnects or when the job restarts (Pinggy free tunnels last 60 minutes; Cloudflare quick tunnels change name when they restart).

## How to join
- **Minecraft Java Edition 1.7 - 1.21.11**: add the server with the Java address from `address.txt` (host:port).
- **Browser (Eaglercraft)**: open the HTTPS URL from `address.txt`, click WASM or JS, then join.
- First join: `/register <password> <password>`, then `/login <password>`.

## Limits to know
- A GitHub Actions job stops after 6 hours. The schedule starts a new run about every 5 hours.
- World changes are not saved between runs. Each run makes a new world.
- Pinggy free tunnels last 60 minutes and then get a new address. `address.txt` updates automatically.
- Free relay services and GitHub Actions have usage limits. This setup is for casual play, not a permanent 24/7 host.
