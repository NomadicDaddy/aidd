# Quickstart

Get aidd running from a source checkout, launch the local web control panel, add a
project, and run your first workflow. See [configuration.md](./reference/configuration.md) for
configuration details and [deployment.md](./reference/deployment.md) for running the panel as a
durable service, including data locations, remote binding, updates, and uninstalling.

## Prerequisites

- **Bun 1.4.5 or newer**: aidd is Bun-first; there is no npm/Node build step. aidd ships as
  source, so Bun is a hard requirement rather than a build-time one.
- **Git**: used for run diffs, the run ledger, and worktrees. On Windows, **Git for Windows is
  required** for the native-family backends (`native`, `ollama`, `lmstudio`, `openai`): the
  agent's shell tool runs through its bundled bash, and the preflight doctor refuses to start a
  run without it (`AIDD_BASH` can point at another `bash.exe`; see
  [configuration](reference/configuration.md)). Outside that Windows native-shell requirement,
  ordinary live-tree runs can proceed without Git. Audits use an isolated worktree by default
  and require Git plus a committed HEAD in the target project on every platform and backend.
  `--audit-live-tree` explicitly opts out of that isolation; see
  [Multi-Audit Runs](architecture/parallel-multi-audit.md).
- **Platform support**: Windows 11 + PowerShell 7 is the primary development platform and the
  only one with browser-smoke coverage. Linux runs the full quality gate (`smoke:qc` and the
  test suite) in CI on pushes to `main`, on `v*.*.*` tags and on pull requests to `main`.
  macOS has no automated coverage; it is expected to work but is verified only by hand. On macOS
  every run that edits the project (audit, coding, interview, todo, triumvirate, validate or an
  editing directive) stops and says why: aidd can't prove there that the git folder is on a local
  disk, which the leases that keep two runs apart depend on. Read-only runs still work. See the
  [README](../README.md#prerequisites).
- No `.env` files: all configuration is JSON (`~/.aidd/config.json` and per-project
  `.aidd/`). Credentials are the exception and belong in environment variables rather than in
  the config file — see
  [credentials in the environment](reference/configuration.md#credentials-in-the-environment).

## Install

aidd is distributed as source. Either clone the repository:

```powershell
git clone https://github.com/NomadicDaddy/aidd.git
cd aidd
```

Or download the source archive for a tagged release from
[the releases page](https://github.com/NomadicDaddy/aidd/releases) and extract it. There are
no prebuilt executables and no container image; a checkout is the artifact.

Then, from the repository root:

```powershell
bun install
```

Confirm the version you are on:

```powershell
bun run start -- --version   # matches the checked-in VERSION file
```

## First CLI run (metadata checks)

Every CLI command is `bun run start -- <flags>`. A project run targets `--project-dir`, and the
flag has no default: a bare `bun run start` with no `--project-dir` exits with
`--project-dir is required` instead of starting a run. `--director` works across the fleet and
does not take it. The control panel is `bun run start:web`.
Start by checking a project's `.aidd/` metadata. These commands do not change application code:

```powershell
bun run start -- --project-dir C:\path\to\my-app --check-features
bun run start -- --project-dir C:\path\to\my-app --check-artifacts
```

`--check-features` validates feature records and roadmap coverage. `--check-artifacts` checks
artifact presence and freshness, then writes `.aidd/.artifacts-check.json` with the results.

`--help` lists every flag and mode:

```powershell
bun run start -- --help
```

## Launch the web control panel

```powershell
bun run start:web      # background-managed launch (writes logs/, PID file)
# or
bun run start -- --web # foreground
```

The panel listens on **http://127.0.0.1:3210** by default (localhost only). It does not
auto-open a browser; navigate to the URL manually. Stop a background instance with:

```powershell
bun run stop:web
```

`start:web` serves the built frontend in `frontend/dist`, and rebuilds it first when any of its
inputs (frontend source, `frontend/public`, `shared/src`, the build configuration or the lockfile)
is newer than the built `index.html`. The build runs into `frontend/dist.next` while the running
panel keeps serving, and the old panel stops only once the new build is ready. If the build fails,
the running panel stays up as it was and `start:web` exits 1. Every start that builds or refuses
adds a dated line to `logs/start-web.log`, and the build's own output is in
`logs/frontend-build.log`. A start with nothing to build writes neither. Only one `start:web` runs
at a time: a second one exits 1 while the first is still starting.

Port, bind host, and the LAN-binding access token are all configurable. See
[configuration.md](./reference/configuration.md) (`web.*` keys) and
[deployment.md](./reference/deployment.md) for remote-binding guidance.

The panel also bundles an embedded terminal pane; press ``Ctrl+` `` to toggle it. Terminal
sessions are backed by persistent PTYs, so they survive page navigation; the pane header offers
a shell picker, a new-tab button, restart, and maximize, and the pane's top edge is a drag
handle for resizing. Press `?` anywhere for the full keyboard-shortcut overlay, or `Ctrl+K` for
the command palette.

The terminal, and **Discard** on a project's Repository tab, need the web token from every caller,
loopback included. Set `AIDD_WEB_AUTH_TOKEN` (or `web.authToken`) and restart the panel. Without a
token the terminal is off and Discard is refused, and each says how to set the token. See
[configuration](./reference/configuration.md#web-settings).

## Add a project

On the **Projects** page, aidd discovers projects under `web.allowedRoots` in
`~/.aidd/config.json`. These roots limit project discovery and the panel's project-path checks;
they are not a filesystem sandbox for agent or recipe shell commands. When
`web.allowedRoots` is omitted it falls back to `[applicationsRoot]`, or, if that is also unset,
to the parent of the aidd checkout.

Folders in `web.ignoredFolders` (`.git`, `node_modules`, `dist`, `logs`, …) are skipped. A
project becomes manageable once it has an `.aidd/` directory; new projects can be onboarded
through the interview/auto-rebuild flows (see [auto-rebuild.md](./reference/auto-rebuild.md)).

The **New Project** panel offers four creation lanes:

- **Create Fresh**: scaffold a new project and launch its initial coding run. The scaffold ships
  no `bun.lock`, so run `bun install` in the project before its first `bun run smoke:qc`. Run it
  again after copying a newer scaffold over a project that was already installed, because the
  earlier lockfile does not list workspaces the newer scaffold adds.
- **From Template**: run a registered scaffold — `web.templates` entries, plus a built-in
  `spernakit` entry that aidd always synthesizes unless you register your own template of that
  name. The built-in entry runs Spernakit's portable generator (`scripts/init.ts`) from the
  checkout named by `web.spernakitInitScript`; when that key is unset, aidd clones
  `web.spernakitTemplateRepo` (default `NomadicDaddy/spernakit`) into `data/templates/spernakit`
  on first use and reuses that clone. Depending on the template's `postCreate`, aidd then
  launches the initial coding run or ingests the scaffolded code. Because the built-in entry is
  always present, this lane is always available.
- **From GitHub**: create a project from a GitHub template repository (`owner/repo`, with an
  optional `#ref`); the clone gets fresh history and is followed by metadata-only intake. This
  lane needs no registered template. The CLI equivalent is
  `bun run start -- new <github-url | owner/repo[#ref]>`.
- **Ingest Existing**: point aidd at an existing codebase; onboarding generates the spec and
  feature backlog before any coding work.

## Run your first workflow

Pick a recipe from the **Recipes** page. Good first choices that do not mutate code:

- **`codebase-analysis`**: analyzes the project without changing implementation code, then writes
  a dated report and `.aidd/CHANGELOG.md` summary.
- An **audit** run (e.g. `--audit SECURITY` from the CLI, or the audit recipes): inspects source
  read-only, then persists its accepted report and any verified findings under `.aidd/`. See
  [Audits](../frontend/content/docs/audits.md).

Recipes are JSON files in `recipes/` (`name`, `description`, `parameters`, `steps`). The
full catalog and step contract are in [recipes.md](./reference/recipes.md).

To launch the same work from the CLI:

```powershell
bun run start -- --project-dir C:\path\to\my-app --audit SECURITY
```

## Where things live

| Path                  | Purpose                                                     |
| --------------------- | ----------------------------------------------------------- |
| `~/.aidd/config.json` | User-level config (roots, default backend/model, web port). |
| `<project>/.aidd/`    | Per-project metadata: spec, features, audits, runs.         |
| `logs/`               | Web backend logs and PID file.                              |
| `data/`               | Web SQLite database and run artifacts.                      |

## Next steps

- [Manage an application with aidd](../frontend/content/docs/manage-an-application.md): plan a milestone, ship a release, and verify what users received.

- [configuration.md](./reference/configuration.md): every config key, merge order, provider/model setup.
- [backends.md](./reference/backends.md): choosing and configuring a backend adapter.
- [recipes.md](./reference/recipes.md) and [Audits](../frontend/content/docs/audits.md): the common workflows.
- [Skills](../frontend/content/docs/skills.md): one-shot directives you can run from the CLI or panel.
