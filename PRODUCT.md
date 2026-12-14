# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Node 25 with no npm dependencies. The server is TypeScript run directly by Node's type stripping, using the built-in `http`, `child_process` and `crypto` modules. The frontend is vanilla HTML, CSS and JavaScript with no build step. It runs on the Mac mini as a launchd agent, and `bin/minder` handles start, stop, restart and status.

## Users

Rafe, the only user. He owns a Mac mini and runs his own projects on it: game servers, bots, web apps, tunnels. He opens Minder from a browser on his Mac most of the time and from his phone when he is away.

## Product Purpose

Minder shows everything hosted on the mini in one place, says what is broken, and lets Rafe fix it without remembering commands. Success means he never has to SSH in to find out whether something is running, why it stopped, or what a public hostname points at.

## Positioning

Minder reads the machine itself rather than a config file someone has to keep in sync. Anything that runs as a daemon counts as a service, whether or not it is reachable off the machine. It follows a request from the public hostname, through the Cloudflare tunnel and the local port, down to the process that answers it.

## Operating Context

- The mini runs macOS 26 on arm64. Rafe's services run under the `rafe` user. The old `lobs` user stays logged in but runs no services.
- Services come from launchd agents and daemons, Docker Desktop containers and compose projects, Cloudflare tunnels (a launchd connector and container connectors), Tailscale serve, Homebrew services, and `claude remote-control` spawners inside a tmux session named `rc`.
- The mini can sit on untrusted networks, so anything new must bind to 127.0.0.1 or the tailnet address.
- Access can be configured as localhost only, tailnet through `tailscale serve`, or a public hostname behind Cloudflare Access. In the Cloudflare case, the server verifies the Access JWT itself.

## Capabilities and Constraints

- Live status for every service: running, stopped, crash looping, last exit code, schedule, ports, logs.
- Actions: start, stop and restart launchd jobs in Rafe's own domain, containers and compose projects. Enable and disable launchd jobs. Read logs. Add and remove Tailscale serve entries.
- System daemons under `/Library/LaunchDaemons` need root, so Minder shows them and gives the sudo command to run, but does not act on them.
- It never displays secret values: environment variable values, tokens, credential files and `.env` contents stay hidden. Names and paths are fine.
- It checks public hostnames and flags routes whose target has no listener.

## Brand Commitments

The name is Minder, chosen because it echoes macOS Finder.

Rafe wants a conventional web dashboard, at the polish level of the Vercel dashboard. That means neutral grays, standard rows and tables, and both light and dark modes. He rejected a themed look, a bronze "lobby directory" world, as ugly on 2026-12-13. Do not bring back a themed world without asking.

## Evidence on Hand

The real inventory of the mini as of 2026-12-13 (launchd jobs, containers, tunnels, hostnames, ports) is the content. There are no screenshots, logos or other assets.

## Product Principles

1. The machine is the source of truth. Minder reads live state instead of keeping its own list.
2. Problems come first. A crash loop or a dead route matters more than forty healthy rows.
3. Every action is one the user could run by hand, and Minder shows what it ran.
4. Secrets never reach the browser.
5. It stays safe to expose: every change is authenticated and protected against cross-site requests.
