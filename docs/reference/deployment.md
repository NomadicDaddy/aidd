# Deployment Guide

How to run the aidd web control panel as a durable local service, where it keeps its state, how to
expose it beyond loopback safely, and how to update, roll back, or remove it.

aidd is distributed as source. Install it by cloning the repository or downloading the source
archive GitHub attaches to a release tag — see [quickstart.md](../quickstart.md) for first-run setup.
There are no prebuilt binaries and no container image; `bun install` resolves dependencies on the
machine that runs it.

## Install

```powershell
git clone https://github.com/NomadicDaddy/aidd.git C:\Tools\aidd
cd C:\Tools\aidd
bun install
```

To pin a specific release rather than tracking `main`, check out its tag:

```powershell
git checkout vX.Y.Z
bun install
```

Downloading the source archive for a tag from the
[releases page](https://github.com/NomadicDaddy/aidd/releases) and extracting it works identically;
run `bun install` inside the extracted directory. A downloaded archive has no git history, so
updating means downloading the next one.

The postinstall step builds the frontend when its assets are missing or older than its build
inputs, unless `AIDD_SKIP_POSTINSTALL_BUILD` is set. `bun run start:web` does the same before it
starts the panel, and a failed build leaves the running panel as it was. A backend started another
way doesn't rebuild the UI; it only warns that the frontend is out of date. To see an edit without
restarting, run `bun run build:frontend` and reload the panel.

### Optional agent launcher

The first-party `skills/aidd` package delegates `/aidd <project> <skill> [arguments]` workflows
to the running aidd service. Install it explicitly from the source checkout:

```powershell
bun run skill:install -- --agent codex
bun run skill:install -- --agent claude
```

These target [Codex's personal skill directory](https://developers.openai.com/codex/skills/)
(`~/.agents/skills/aidd`) and [Claude's personal skill directory](https://code.claude.com/docs/en/skills)
(`~/.claude/skills/aidd`). In Codex, invoke `$aidd` or select it from `/skills`; in Claude, use
`/aidd`. For a separate skill catalog, use `--directory <skills-root>` instead of `--agent`.

The installer copies the canonical package and records this checkout's path in `installation.json`.
Run the same command after updating aidd. It refuses unmanaged destinations and locally edited
managed files. Installation is optional, launches no workflow, and does not start the service.
The launcher resolves registered projects and native skills through the existing authenticated
API, preserves the selected workflow's approval rules, and follows the resulting session.

## Configuration File Location

aidd is JSON-only (no `.env`). Config merges in this order, with later sources overriding earlier:

1. Built-in defaults
2. `~/.aidd/config.json` (user-level)
3. `<project>/.aidd/aidd.config.json` (project-level overrides)
4. CLI flags

The repository ships `config.json.example` showing every accepted key. Copy it to
`~/.aidd/config.json` and trim it to the keys you need. The web control panel's settings live under
the `web` object:

| Key                  | Default                                 | Purpose                                                            |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| `web.hostname`       | `127.0.0.1`                             | Bind hostname. Non-loopback requires `allowRemote`.                |
| `web.port`           | `3210`                                  | Bind port. Overridable per launch with `--port`.                   |
| `web.allowRemote`    | `false`                                 | Allows non-loopback hostnames when `true`.                         |
| `web.allowedOrigins` | none                                    | Extra browser origins trusted, whatever `allowRemote` is set to.   |
| `web.allowedRoots`   | `[applicationsRoot]` or runtime parent  | Filesystem roots the backend may read project metadata from.       |
| `web.dataDir`        | `data` under the runtime base directory | SQLite, run logs, and web runtime data root.                       |
| `web.authToken`      | none                                    | Access token for the web API; required when `allowRemote` is true. |

Clients send the access token to the web API using the standard `Authorization: Bearer` scheme.
Set it with `AIDD_WEB_AUTH_TOKEN` in preference to the config file.

To exercise the token guard, run `bun run aidd-client -- --host <address> --path /api/v1/projects`
against the bound non-loopback address. A `127.0.0.1` request is loopback-exempt and passes without
the token, with two exceptions. Discarding working-tree changes and every terminal operation need
the token from every caller, loopback included. When no token is configured, the terminal is
switched off and Discard is refused, each with how to set one. See
[configuration.md](./configuration.md#web-settings).

See [configuration.md](./configuration.md) for the complete schema and the remaining `web.*` keys.

## Start And Stop

```powershell
bun run start:web            # stop any prior listener, then start the web backend
bun run stop                 # or: bun run stop:web (graceful shutdown, then PID/port fallback)
bun run stop:web --port 3210 # stop a listener on a specific port
bun run start -- --web       # foreground, no background management
```

The backend writes its own PID to `logs/backend.pid` once it has bound the port, and removes the
file on clean shutdown. A foreground launch stops with `Ctrl+C`.

`stop:web` first POSTs to the backend's own shutdown endpoint so the listener closes and releases
the port cleanly. If that does not free the port it falls back to the PID file and a port scan, but
on Windows it refuses to force-kill by default: it exits 2 and tells you to re-run
`bun run stop:web -- --force`.

Listener settings changed from the Settings page persist to `~/.aidd/config.json`. Saving a new
`hostname`, `port`, or `allowRemote` value restarts aidd-web. When the address stays the same, the
page reloads once a new panel answers there. When it changes, the page cannot confirm that what
answers at the new address is aidd (the panel sends no CORS headers and refuses other origins), so
once the old panel has stopped answering and something answers there it offers an **Open** link instead of
moving on its own.

The port comes from the user-level `~/.aidd/config.json`, not from the checkout you run the command
in. By default `start:web` first runs `stop:web` against that port, which shuts down the aidd panel
listening there (and refuses to start if that stop is refused); `--wait-for-release` waits for the
port to be released instead, stopping nothing. The panel's own restart names itself to
`start:web` (`--restart-handoff`, with its process id) and is signaled through a file in `logs/`,
not through its port, so it is reached whatever address it is bound to and no other listener is
ever stopped. In every case the old panel is stopped only after any frontend rebuild has
succeeded. With one checkout that is what you want. With a second checkout on the same machine (a
release check, a clone for testing), its `start:web` stops the first checkout's panel. Give the
second checkout its own user profile:
point `HOME` and `USERPROFILE` at a scratch directory holding a config with a different
`web.port`, and use that same environment for its `stop:web`.

## Remote Binding Constraints

The panel binds loopback (`127.0.0.1`) by default and refuses non-loopback hostnames unless
`web.allowRemote` is `true`. To expose it on a trusted LAN:

```json
{
	"web": {
		"allowRemote": true,
		"allowedOrigins": ["http://192.0.2.10:3210", "http://demo-host:3210"],
		"hostname": "0.0.0.0",
		"port": 3210
	}
}
```

This example leaves the token out on purpose: set `AIDD_WEB_AUTH_TOKEN` in the backend's
environment first, because with `allowRemote` true the backend refuses to start without a token.

- An Origin allowlist is enforced on `/api/*` and `/ws` for every panel, whatever `allowRemote` is
  set to; a request that sends an `Origin` header outside the allowlist (the listener, its loopback
  aliases, interface origins and `allowedOrigins`) is rejected with HTTP 403.
- `allowedOrigins` is additive: the effective allowlist always includes the active listener origin,
  plus the loopback aliases when the listener is a loopback or wildcard address. List stable
  machine names or fixed LAN IPs here.
- When `hostname` is `0.0.0.0` or `::`, detected local network interface origins are trusted
  automatically.
- Keep `web.authToken` set for every exposed listener; the web backend refuses to start when
  `allowRemote` is true and no token is supplied (see
  [Web Settings](./configuration.md#web-settings) for why the check lives at startup). Supply it
  through `AIDD_WEB_AUTH_TOKEN` rather than writing it into `~/.aidd/config.json`, so an agent that
  reads your config file does not read your access token with it — see
  [configuration.md](./configuration.md#credentials-in-the-environment).

To verify a LAN-facing listener without changing config:

```powershell
bun scripts/crawltest.ts --local-network --base-url http://demo-host:3210 --local-network-host demo-host --page /settings
```

### Reverse proxy

The tracked root `Caddyfile` fronts the panel at `https://aidd.local` with Caddy's internal CA and
proxies to `127.0.0.1:3210`. A proxied request reaches the backend as a forwarded request, and the
bearer-token guard denies forwarded requests that carry no valid token even though the listener is
loopback, so the proxy only works with `AIDD_WEB_AUTH_TOKEN` set in the backend's environment and
`https://aidd.local` listed in `web.allowedOrigins`. Without the token every proxied request under
`/api/` is a 401 (the guard covers the API, not the static panel assets); without the origin entry
the browser's requests are 403. `web.allowRemote` can stay `false`:
the backend itself still binds loopback.

## Log And Data Locations

All runtime state is written under the repository root:

| Path                             | Contents                                                             |
| -------------------------------- | -------------------------------------------------------------------- |
| `data/aidd-panel.db`             | Web control panel SQLite database (plus a writer-lock sidecar file). |
| `data/skills/`                   | Managed skill packages and `catalog.json` import provenance.         |
| `data/` (per `web.dataDir`)      | Run logs and other persistent web runtime data.                      |
| `logs/backend.pid`               | PID of the running web backend; removed on clean shutdown.           |
| `logs/backend.log`               | Detached backend stdout, with up to five `.1`-`.5` archives.         |
| `logs/backend.error.log`         | Detached backend stderr, with up to five `.1`-`.5` archives.         |
| `logs/backend-restart.log`       | Restart supervisor stdout, with up to five `.1`-`.5` archives.       |
| `logs/backend-restart.error.log` | Restart supervisor stderr, with up to five `.1`-`.5` archives.       |

`bun run start:web` checks both backend logs before opening the detached process's output files.
A log at or above 10 MiB is renamed to `<name>.1`, older archives shift toward `<name>.5`, and the
oldest is removed. Archives older than 30 days are also removed. If a file cannot be renamed,
the launcher reports the failure and leaves the active log intact.

While the backend runs, it checks the two backend logs and the two restart logs every 30 seconds.
A log that has reached the 10 MiB rotation threshold is copied to an archive and truncated in
place, so any open output handle remains usable. The same five-archive and 30-day retention
limits apply, and the check is also what removes archives past them, so that pruning happens
periodically while the backend runs. Logs can exceed 10 MiB between checks. Foreground output
goes to the terminal; the backend's periodic task still checks any existing detached log files.

The restart logs are written by the supervisor a panel restart starts, which may still hold them
open after `stop:web` reports the listener gone. `start:web` therefore never renames them; only
the backend's periodic check bounds them. A restart that fails leaves its restart logs as they
are until the next backend runs.

`web.dataDir` must resolve inside the runtime root `data/` directory and must never target
`backend/data`; config resolution throws on either violation. Nothing under `data/` or `logs/` is
tracked in git, so runtime state survives `git pull` untouched. `logs/` is ignored wholesale, but
`data/` is ignored by per-pattern rules that do not cover `data/skills/` — do not `git add data`.

## Update And Rollback

**Update:**

1. Let every run finish, or stop it, whether the panel or the CLI started it. Panel runs are
   detached and keep going after `stop:web`. This matters most when you update from v3.7.0 or
   earlier: 3.9.1 changed how feature leases are stored, and a newer aidd does not read the leases
   an older run holds, so it could start a second run on the same feature.
2. Stop the running backend (`bun run stop:web`).
3. `git pull` (or `git checkout vX.Y.Z` for a specific release).
4. `bun install` — the lockfile may have moved.
5. `bun run start:web`.

`data/` and `logs/` are untracked, so they carry forward across updates automatically. Take a copy
of `data/` before a major version jump if the history matters to you.

**Schema baseline note:** a new install creates its database from the single `0001_baseline`
migration; later releases extend it through the `schema_migrations` ledger. A database whose tables
were created by anything other than that baseline — the ledger lacks the `0001_baseline` row — is
**not** upgraded in place: aidd refuses to start and names the fix. Stop aidd, remove
`data/aidd-panel.db` together with its `-wal`, `-shm`, `.lock` and `.writer` sidecars, and start again to
create a fresh database. Take a copy first if the history matters to you; nothing imports it back.

**Start refused by the writer lock:** the backend that writes the database holds an operating-system
lock on `data/aidd-panel.db.writer`, which the system drops the moment that process ends, however it
ends. A refused start therefore means a backend process is still running: find it with the process
id that `data/aidd-panel.db.lock` records (`Get-Process -Id <pid>` or `ps -p <pid>`), and stop it
with `bun run stop:web` or by ending that process. The `.lock` file is only a record of who holds
the database; a left-over one never blocks a start, and deleting either file does not release a
running backend's hold.

**Rollback:**

1. Stop the running backend.
2. `git checkout` the previous tag and re-run `bun install`.
3. Only roll back across versions that share the same schema baseline: an older build may not read
   a database written by a newer schema. If schemas diverge, restore the `data/` snapshot taken
   before the update.

## Uninstall

A source install keeps its runtime data in the checkout. User configuration and an explicitly
installed optional agent launcher live under the user profile and need separate cleanup.

1. **Stop the backend** (`bun run stop:web`, or kill the PID in `logs/backend.pid`).
2. **Back up `data/` first if you want to keep panel history or imported skills.** The SQLite
   database, run data, and `data/skills` catalog live inside the checkout, so deleting the
   directory discards them.
3. **Delete the checkout directory.** This removes the source, `node_modules/`, and the runtime
   `data/`/`logs/`.
4. **Optionally remove user config** at `~/.aidd/config.json` for a clean slate. It exists if you
   created one or ever saved the Settings page, which writes to that path.
5. **If you installed the optional agent launcher**, remove only its managed `aidd` skill package
   from the agent skill directory you selected. Deleting the checkout does not remove that copy.

**Never delete a project's own `<project>/.aidd/` directory as part of uninstalling aidd.** Those
hold each project's spec, features, audits, and run history. They are owned by the project, not the
install, and aidd never removes them automatically. Deleting the aidd checkout leaves every
project's `.aidd/` untouched.

## Verification

Before committing docs changes in aidd, check their links; the commit hooks run the format and
leak checks:

```powershell
bun run check:docs
```

For metadata changes, run the check that matches what you changed:

```powershell
bun run start -- --project-dir . --check-features
bun run start -- --project-dir . --check-artifacts
```

Code changes take `bun run smoke:qc:fast`. See [the docs index](../README.md#validation).
