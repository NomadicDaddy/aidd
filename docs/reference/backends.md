# Backend Adapters

All backends implement `CLIBackend` and emit normalized `AgentEvent` values.

Event normalization lets the orchestrator handle provider output without knowing whether the source
was the native backend, Ollama or LM Studio through the native backend, or an external CLI process
(Claude Code, Cline, OpenCode, KiloCode, Codex, or Grok).

Adapter responsibilities:

- build the backend command or invoke the native backend loop
- preserve raw stdout/stderr as `raw_log` events
- parse backend-specific output into assistant text, tool calls, tool results, usage, rate limits,
  errors, and done events
- rely on `monitorBackend` for idle/nudge/kill policy

## Supported Backends

| Backend       | Runtime path                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| `native`      | In-process OpenAI-compatible agent loop in `shared/src/agent/` (native backend in `shared/src/backends/native.ts`).   |
| `ollama`      | Native backend with Ollama provider defaults.                                                                         |
| `lmstudio`    | Native backend with LM Studio provider defaults.                                                                      |
| `openai`      | Native backend with OpenAI provider defaults (direct `api.openai.com`, no external CLI).                              |
| `claude-code` | External Claude Code CLI process; `stream-json` output handled by the shared default parser (`parsers/plain.ts`).     |
| `cline`       | External Cline CLI process with dedicated parsing for both of Cline's NDJSON output formats.                          |
| `opencode`    | External OpenCode CLI process; JSON output handled by the shared kilo/opencode parser (`parsers/opencode-family.ts`). |
| `kilocode`    | External KiloCode CLI process; JSON output handled by the shared kilo/opencode parser (`parsers/opencode-family.ts`). |
| `codex`       | External Codex CLI process with dedicated JSON/event parsing.                                                         |
| `grok`        | External Grok Build (`grok`) CLI process with dedicated streaming-json parsing.                                       |

`shared/src/plan/types.ts` is the source of truth for backend names. Unsupported backend names are
rejected at input boundaries before a run plan is executed. `cline`, `codex`, and `grok` each use a
dedicated parser, `opencode` and `kilocode` share one, and `claude-code` falls back to the shared
default parser (`parsers/plain.ts`), which handles both tagged plain-text lines and generic JSON
envelopes.

## Setting Up a Backend

Pick the default backend with the top-level `cli` key in `~/.aidd/config.json`, or override per run
with `--cli <name>`. There are two families:

- **`native` / `ollama` / `lmstudio` / `openai`**: aidd talks to an OpenAI-compatible model provider
  itself. Simplest if you have a provider API key (or a local Ollama / LM Studio server). No extra
  tool to install.
- **`claude-code` / `cline` / `opencode` / `kilocode` / `codex` / `grok`**: aidd drives an
  external agent CLI you install and sign in to separately.

### Native backend (`native`)

The native backend calls an OpenAI-compatible provider directly. Five providers ship with defaults:

| Provider          | Default model        | Base URL                       | API key                     |
| ----------------- | -------------------- | ------------------------------ | --------------------------- |
| `zhipu` (default) | `glm-5.3`            | `https://api.z.ai/api/paas/v4` | required (`ZHIPU_API_KEY`)  |
| `xai`             | `grok-4.6`           | `https://api.x.ai/v1`          | required (`XAI_API_KEY`)    |
| `openai`          | `gpt-6-astra`        | `https://api.openai.com/v1`    | required (`OPENAI_API_KEY`) |
| `ollama`          | `gpt-oss:20b`        | `http://localhost:11434/v1`    | none (local)                |
| `lmstudio`        | `openai/gpt-oss-20b` | `http://localhost:1234/v1`     | none (local)                |

The `zhipu` default is Z.ai's general API, and the native loop wants a Standard Z.ai key, billed to
your account balance or a usage bundle. A GLM Coding Plan key belongs in one of the coding CLIs Z.ai
lists, such as `claude-code` or `opencode`, not in the native loop:
[vendor-terms.md](./vendor-terms.md) explains why and how Z.ai bills each key type, with each
vendor's terms for the way aidd uses it.

The direct client currently uses Chat Completions. Astra supports that endpoint for text, but
[Astra tool calls require the Responses API](https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra#migration-quickstart).
Direct OpenAI workflows that use tools therefore require a client transport migration; replacing
the default model name does not provide that compatibility.

Configure it in `~/.aidd/config.json`:

```json
{
	"cli": "native",
	"defaultProvider": "zhipu",
	"providers": {
		"zhipu": { "model": "glm-5.3" }
	}
}
```

Supply the key through the environment so an agent reading the config file does not receive it:

```powershell
$env:ZHIPU_API_KEY = "sk-…"   # or XAI_API_KEY; NATIVE_API_KEY works for any provider
```

Or name a file that holds the key in `providers.<name>.apiKeyFile`, which works whichever way the
panel is started. See [where a provider key comes from](configuration.md#where-a-provider-key-comes-from).

Resolution precedence for each setting is **environment → `providers.<name>` → built-in default**
(`NATIVE_PROVIDER`, `NATIVE_API_KEY` or the provider's own `OPENAI_API_KEY`/`ZHIPU_API_KEY`/
`XAI_API_KEY`, `NATIVE_BASE_URL`, `NATIVE_MODEL`). A missing required key fails fast with a message naming the variable to set. API
keys are used only in the request auth header, never logged.

**Windows needs Git for Windows.** The native-family backends run the agent's shell tool through
Git Bash, so on Windows the preflight doctor ends the run with
`preflight doctor: no usable bash found on Windows` when neither `AIDD_BASH` nor a Git for Windows
install is present. Install Git for Windows, or point `AIDD_BASH` at a `bash.exe`; the resolution
order is in [configuration](configuration.md).

### OpenAI (direct API)

`openai` is a backend name that runs on the native machinery pointed at `https://api.openai.com/v1`.
aidd drives its own agent loop against OpenAI's Chat Completions API directly — no external Codex CLI
to install or sign into. (The separate `codex` backend still exists for driving OpenAI's own Codex CLI
harness.)

```json
{ "cli": "openai", "providers": { "openai": { "model": "gpt-6-astra" } } }
```

Supply the key via `OPENAI_API_KEY` or `NATIVE_API_KEY`. The user-config fallback
`providers.openai.apiKey` is still accepted, but keeping credentials outside the file avoids
disclosing them when an agent inspects config.
`reasoning_effort` is forwarded to reasoning-capable models; requests use the Chat Completions API
(not the Responses API). Remote providers stream responses by default (SSE), which keeps long
reasoning turns from tripping upstream idle timeouts and feeds the live run console mid-turn:
assistant narration streams into the console as it is generated, reasoning phases surface as
throttled `[reasoning… Nk chars]` progress lines, and the `AIDD_RESULT` payload is collapsed to a
compact note. Local providers (`ollama`, `lmstudio`) default to non-streaming and log per turn.
Override per provider with `providers.<name>.stream` (set `false` for an endpoint that is not
OpenAI SSE-compatible) and tune the no-bytes stall timeout with
`providers.<name>.streamIdleTimeoutMs` (ms).

### Ollama (fully local, no key)

`ollama` is a backend name that runs on the native machinery with Ollama's defaults: a local model
server and no API key. With the default local endpoint, model requests stay on your machine;
agent tools and shell commands can still make network requests.

```json
{ "cli": "ollama", "providers": { "ollama": { "model": "gpt-oss:20b" } } }
```

Make sure Ollama is running and the model is pulled (`ollama pull gpt-oss:20b`).

### LM Studio (fully local, no key)

`lmstudio` is a backend name that runs on the native machinery with LM Studio's defaults. LM Studio
exposes an OpenAI-compatible server at `http://localhost:1234/v1`, so aidd talks to it the same way it
talks to any other provider. The default local endpoint needs no API key and keeps model requests
on your machine; agent tools and shell commands can still make network requests.

```json
{ "cli": "lmstudio", "providers": { "lmstudio": { "model": "openai/gpt-oss-20b" } } }
```

Start LM Studio's local server (Developer → Start Server) and load a model first. The `model` id must
match the model loaded in LM Studio; the built-in default is only a placeholder. aidd does not send
`reasoning_effort` to LM Studio, since it is not part of LM Studio's documented chat parameters.

### External CLI backends (`claude-code`, `cline`, `opencode`, `kilocode`, `codex`, `grok`)

aidd spawns an agent CLI you provide; authentication and model config for that tool live in the tool
itself. To use one:

1. **Install and sign in** to the CLI per its own docs, and confirm the command is on your `PATH`:
   `claude` (claude-code), `cline`, `opencode`, `kilo` (kilocode), `codex`, or `grok`.
2. **Point aidd at it** with `cli` (or `--cli`), and optionally pin a model with `backends.<name>.model`:

    ```json
    { "backends": { "opencode": { "model": "zai-coding-plan/glm-5.3" } }, "cli": "opencode" }
    ```

**Provider keys an external CLI receives.** These CLIs run their agent's shell outside aidd's
policy, so aidd gives each one only the provider key it reads itself. Codex gets `OPENAI_API_KEY`,
Grok gets `XAI_API_KEY`, and every other external CLI (Claude Code, Cline, OpenCode, KiloCode) gets
neither. `NATIVE_API_KEY` and `ZHIPU_API_KEY` reach no external CLI; only the native backend reads
them. The key follows the backend aidd is starting, not the command's name or path, and the rule
covers the whole environment the CLI starts with, including any variable aidd sets for that
command, with names compared regardless of case. A CLI's own credentials, such as
`ANTHROPIC_API_KEY` or `CLINE_API_KEY`, pass through unchanged.

> **Cline (`cline`).** Install `cline`, run `cline auth`, and leave provider selection in Cline.
> aidd runs Cline non-interactively with JSON output and tool auto-approval, pipes the prompt over
> stdin, and passes only optional model and reasoning overrides. Cline 3.0.47 requires a fixed
> non-user-controlled positional bootstrap before it will read JSON-mode stdin; the actual aidd
> prompt remains exclusively on stdin. A `backends.cline.model` value is a bare model id scoped to
> the provider Cline is authenticated against (`cline auth -p <provider> -m <model-id>`), not a
> `provider/model` slug. Reasoning maps `minimal` to `low` and `max` to `xhigh`;
> other supported levels pass through. Modern `agent_event`/`run_result` streams provide live text,
> reasoning, tool events, token usage, and cost. Per-iteration `usage` events stream live and are
> reconciled against the terminal `run_result` aggregate, so totals stay exact and a run that dies
> mid-flight still reports the tokens it spent. Older `ask`/`say` streams remain accepted as a
> compatibility fallback.

> **Grok Build (`grok`).** Install via xAI's instructions (docs.x.ai/build) and authenticate with
> `grok login` or `XAI_API_KEY`. aidd runs it headless with `--permission-mode bypassPermissions` and
> delivers the prompt via `--prompt-file` (grok does not read a prompt from stdin). Its default model
> is `grok-4.6`. aidd passes `low`, `medium` and `high` to `--reasoning-effort` unchanged, sends
> `xhigh` as `high`, and omits the flag for `none` and `minimal`. Grok 1.x reports tool activity as
> `tool_call` / `tool_call_update` events, and aidd shows those steps in the Live Console; builds up
> to 0.2.101 ran tools silently and emitted only reasoning and final text.

> **Model ids are the CLI's, not aidd's.** `backends.<name>.model` is passed straight through to the
> tool, so it must be an id that tool accepts. For example OpenCode wants the provider-qualified form
> `zai-coding-plan/glm-5.3` (run `opencode models` to list valid ids). A bare or wrong-prefix id
> makes the provider return an "Unexpected server error". Omit `model` to use the CLI's own default.

Each external CLI (plus native) has a backend-specific prompt fragment under `prompts/_cli/` so
tool-use guidance matches the active backend.

## Verifying a backend

Run the backend smoke, which exercises every backend it finds on `PATH` and skips, with a warning,
any whose CLI is missing. Three things to know first:

- An external row spawns the real CLI and spends tokens: one billable iteration per CLI found.
- The four native-family rows (`native`, `ollama`, `lmstudio`, `openai`) run with `--simulation`,
  so they prove aidd's plumbing and completion contract, not the provider behind them.
- A failed row, or a skipped one whose CLI is missing, only warns. Under `--require-external`
  both count as failures and change the exit code.

```powershell
bun run smoke:backends
bun run smoke:backends -- --require-external
```

Or prove the wiring without spending tokens using native simulation:

```powershell
bun run start -- --project-dir C:\path\to\a-project --cli native --simulation --max-iterations 1 --feature <id>
```

## Provider Rest

A resting backend starts no new runs until its rest ends. Runs already going are never switched;
rest is decided once, when a launch picks its backend.

- **Who rests.** Any backend can be rested by hand. `claude-code`, `codex` and `grok` also rest on
  their own: when a run hits a rate limit that reports its reset time, that backend rests until
  the reset plus `rateLimitBufferSeconds`. A limit with no reset time rests nothing, and the run
  keeps its old `rateLimitBackoffSeconds` retry. The run that hit the limit still waits or ends as
  before. `native` rests on its own in one case: a `native` run on `zhipu` that has retried zai's
  exhausted weekly limit (HTTP 429, code 1310) for an hour ends, and `native` then rests for an
  hour. That rest withholds every `native` launch, whatever provider it would use.
- **aidd never substitutes on its own.** A launch whose backend came from a default or standing
  configuration (a schedule, a recipe step, the Director, an audit, project creation) is refused
  while that backend rests, with the rest's reason and end: the panel answers 409, the CLI exits
  2, and a schedule's execution records it. Only `providerRestSubstitutes` allows a move:
  `{ "native": ["codex"] }` lets a resting `native` go to `codex`, in that order, and nothing else.
  The substitute runs on its own model and effort, and the run is marked **Substituted** with a
  note such as `codex, substituted for native: resting until 17:40 (rate limit)`. If every allowed
  substitute rests too, the refusal also gives the time the first of those rests ends.
- **When you picked it** (the Runs launch form, a feature launch, a directive), it is refused, not
  moved. The panel offers **Relaunch on** a free allowed substitute, if any, and **Run anyway**. On
  the CLI, `--cli` is your pick: a resting one exits 2; `--ignore-rest` runs it anyway.

Set and end rests in **Settings → Run Engine → Provider Rest**, or from the CLI:

```powershell
bun run start -- rest
bun run start -- rest set claude-code --until 2h --reason "weekly quota"
bun run start -- rest clear claude-code
```

`--until` takes a duration (`90m`, `2h`), a local time (`17:40`, today or else tomorrow), or an
ISO date and time. Rests live in `data/provider-rest/`, one file per backend, so the panel and the
CLI see the same rests.

## Token Usage

aidd counts tokens from the JSON output of the runs it launches. It doesn't read a CLI's own session
files or a provider's API. Every parser normalizes into one convention, so totals compare across
backends: cached tokens are a subset of input, and reasoning tokens are a subset of output.

| Backend                | What aidd reads                     | How the CLI reports it                                                                                                                                                                                    |
| ---------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code`          | stream-json messages and the result | Disjoint prompt buckets, so input is `input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens`. Usage repeats on every content block of a message, so it's deduplicated by `message.id`. |
| `codex`                | `turn.completed` usage              | Already follows the convention.                                                                                                                                                                           |
| `grok`                 | the `end` event                     | Cache reads sit outside input. Reasoning is already inside output. The per-turn `usage` events are ignored because `end` already sums them, so a Grok run that dies before `end` reports no tokens.       |
| `kilocode`, `opencode` | `step-finish` tokens, one per step  | All buckets are disjoint, so input is `input` + `cache.read` + `cache.write`, and output is `output` + `reasoning`.                                                                                       |

Two Claude Code fields look authoritative and aren't. A streamed message's `output_tokens` is a
snapshot taken mid-stream. The result line's `usage` covers the main thread only. Its `modelUsage`
covers the whole session, subagents included, so aidd takes the larger of the two for each token type. A run that dies before its result keeps the prompt tokens already
streamed, but not the output.

To cross-check a run aidd launched, read its log at `data/run-logs/<run-id>.log`, which keeps the
CLI's JSON output. aidd starts Claude Code with `--no-session-persistence`, so its Claude runs have no
transcript.

For a CLI's usage outside aidd, it keeps its own history:

- **Claude Code:** `~/.claude/projects/<project>/<session-id>.jsonl`, plus one file per subagent under
  `<session-id>/subagents/`. Add the subagent files, since the main transcript doesn't repeat them.
  Deduplicate by `message.id` and skip the model `<synthetic>`. Claude Code's documentation says it
  removes transcripts after a period of inactivity, 30 days by default, unless `cleanupPeriodDays`
  says otherwise.
- **Kilo:** the SQLite database `~/.local/share/kilo/kilo.db`, in WAL mode, so open it read-only or copy
  it first. The `session` table has per-session totals, and `step-finish` rows in the `part` table
  have the per-step amounts.

## Parser Coverage

Parser fixture tests live under `test/fixtures/backends/{backend}`. Each backend has success,
rate-limit, and malformed-output fixtures so parser behavior can be changed deliberately instead of
accidentally. When changing adapter behavior, re-run the backend smoke (see
[Verifying a backend](#verifying-a-backend)).
