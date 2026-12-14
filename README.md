# Minder

Minder shows everything this Mac hosts and lets you start, stop and restart it from a browser. It reads the machine directly, so there is no service list to keep up to date.

It covers:

- launchd agents in `~/Library/LaunchAgents`, and your system daemons in `/Library/LaunchDaemons` (shown with the sudo commands, never changed)
- Docker containers and compose projects
- Cloudflare tunnels, with every public hostname followed to the process that answers it
- Tailscale serve entries, which you can add and remove
- listening ports and whether the network can reach them
- `claude remote-control` spawners and tmux sessions

## Run it

```
bin/minder start            # install the launchd agent and start it
bin/minder start --build    # run the tests first
bin/minder restart          # stop, test, start
bin/minder stop
bin/minder status
```

Minder runs as the launchd agent `com.rafe.minder` and listens on `http://127.0.0.1:8790`. It needs Node 24 or newer and has no npm dependencies. Its log is `~/Library/Logs/com.rafe.minder.log`.

## Adding a service

```
bin/minder add my-api --run "node server.js" --dir ~/code/my-api --port 9100 --tailnet --public my-api.lobslab.com
```

This writes and loads a launchd agent (`com.rafe.my-api`, kept alive, logging to `~/Library/Logs/com.rafe.my-api.log`), waits for the port to answer, and serves it on the tailnet. It also routes the public hostname through this Mac's cloudflared tunnel and puts it behind a Cloudflare Access sign-in, letting in the same people who can open Minder. Use `--allow` for another list of emails, `--open` for no sign-in, and `--schedule "every 5m"` for a job instead of a server. `bin/minder remove my-api` undoes all of it. `bin/minder list` and `bin/minder logs NAME` show what runs. Run `bin/minder help` for every option.

The Minder skill in `~/.claude/skills/minder` tells Claude sessions to use these commands.

## Reaching it

Minder only listens on loopback. The Settings page sets up two other ways in.

On the tailnet, `tailscale serve` forwards `https://<this-mac>.<tailnet>.ts.net:8790` to Minder, and only your tailnet devices can reach it.

Through Cloudflare, a tunnel ingress rule sends a public hostname to `http://127.0.0.1:8790`, and a Cloudflare Access application sits in front. Minder checks the Access token on every request: the signature against your team's keys, the audience, the issuer and the expiry. It refuses any request that crossed Cloudflare without a valid token, whatever host it claims.

Changes need a same-origin JSON request with the `X-Minder-Request` header, so other websites cannot trigger them. Minder answers only on loopback, your tailnet name and the Cloudflare hostnames you configure.

## Configuration

`~/.config/minder/config.json`. Settings writes it for you. The fields:

| Field | Meaning |
|---|---|
| `listen` | Host and port. Keep the host at `127.0.0.1`. |
| `cloudflareHosts` | Public hostnames that reach Minder through a tunnel. |
| `access.cloudflare` | `enabled`, `teamDomain`, `aud`, and an optional `allowedEmails` list. |
| `refreshSeconds` | How often the page refreshes. |
| `launchd.systemInclude` | Which system daemon labels to show. |
| `launchd.userExclude` | Which agent labels to hide. |
| `hostnames` | Extra public hostnames to check. |
| `expectedOpenProcesses` | Processes allowed to listen on every network without a warning. |
| `cloudflare.tokenFile` | A read-only Cloudflare API token, used to show who Access lets in. Defaults to `~/.config/minder/cloudflare-token`. |
| `cloudflare.accountId` | Your Cloudflare account ID, needed when the token cannot list accounts. |

To see who can open each public hostname, create a Cloudflare API token with "Access: Apps and Policies", "Access: Audit Logs" and "Access: Groups" set to Read, and save it with `(umask 077; cat > ~/.config/minder/cloudflare-token)`. The Addresses page then shows each hostname's Access policies and recent sign-ins. The token never reaches the browser.

## Limits

Minder never sends secret values to the browser. Environment variable values, `.env` files and credential files stay on the Mac, and it hides argument values and log lines that look like tokens.

It does not change system daemons, because that needs root. It shows the sudo commands instead.

It will not stop or disable itself. Use `bin/minder stop` for that.

The Activity page lists every action with the exact commands it ran. The same list is kept in `~/.local/state/minder/activity.jsonl`.

## Development

```
node --test "test/*.test.ts"
```

The server is TypeScript run directly by Node. The page is plain HTML, CSS and JavaScript in `web/`.
