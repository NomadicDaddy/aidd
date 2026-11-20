# Privacy

aidd is local-first. It runs on your machine and does not phone home.

## No telemetry by default

aidd does not send usage analytics, crash reports, or any telemetry to us or to any third
party. The **Telemetry** dashboard you see in the control panel is entirely local: every
invocation is recorded in a local SQLite database and read back only to render that dashboard.
Nothing in the telemetry service makes outbound network calls. See
[frontend/content/docs/telemetry.md](frontend/content/docs/telemetry.md).

Alongside invocations, the panel keeps two other local records, both described in full by the
**What aidd records** panel on the Telemetry page:

- **System and browser health**: CPU, memory, heap, RSS, disk, event-loop latency, connections,
  requests, and Core Web Vitals against a sanitized route path. Samples are retained locally for up
  to 30 days.
- **AI call diagnostics**: a rotating local log of call timing, provider and model, endpoint host,
  request size, outcome, optional project/run identity, and reported tokens. Prompt and response
  contents are not written to it. The log rotates at 10 MB, keeping up to five archives.

## Where your data lives

| Data                                  | Location                                                      |
| ------------------------------------- | ------------------------------------------------------------- |
| User settings                         | `~/.aidd/config.json`                                         |
| Provider keys, tokens                 | your environment first, or `~/.aidd/config.json` if set there |
| Web app database (runs, telemetry, …) | the local `data/` directory                                   |
| Per-project metadata, runs, audits    | each project's `.aidd/` directory                             |
| Logs                                  | the local `logs/` directory                                   |

Provider API keys and channel tokens are read from the environment first, or from
`~/.aidd/config.json` if you set them there; see
[docs/reference/configuration.md](docs/reference/configuration.md#credentials-in-the-environment).
They are never exposed through the web settings surface.

## What does leave your machine

aidd makes network calls only through the actions below. Each is one you configure or ask for:

- **Your chosen AI backend/provider.** When you run a workflow, the relevant project content
  and prompts are sent to the backend you selected (e.g. an OpenAI-compatible API, or a local
  Ollama instance that stays on your machine). What is sent, retained, and logged is governed
  by that provider's own privacy policy. A local backend keeps your prompts on the machine, but
  isolated audit setup, project scripts and agent shell commands can still reach the network.
- **The Telegram bridge**, only if you configure `channels.telegram`: it long-polls
  Telegram's API to exchange messages with the chat ids you allowlist.
- **A source repository you ask aidd to clone**, when you create a project from a template or
  GitHub repository (`git clone --depth 1` against the source you named).
- **Dependency setup and shell commands.** Isolated audit setup runs the project's frozen Bun
  install, which can contact package registries. Agent and recipe shell commands can make their
  own requests.
- **The opt-in CodeRabbit CLI review**, only when you run the `coderabbit` skill: the CLI uploads
  the project's diff to CodeRabbit's service.

[docs/reference/what-aidd-modifies.md](docs/reference/what-aidd-modifies.md#agent-backends-and-network)
lists each of these in full.

aidd does not bind to the network by default: the web panel listens on `127.0.0.1`. Remote
binding is opt-in; see [docs/reference/deployment.md](docs/reference/deployment.md).

## Your control

Your project metadata under `.aidd/` is yours; uninstalling aidd does not touch it. You can
delete the local `data/` and `logs/` directories and `~/.aidd/config.json` at any time to
remove aidd's own stored state.
