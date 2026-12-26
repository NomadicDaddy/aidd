# Vendor Terms for the Backends aidd Drives

**This is not legal advice.** It summarizes what each vendor's own published text said when it was
checked on 2026-11-29, so you can see which terms apply to the way aidd uses that vendor. Vendors
change these terms often. Most of the pages below were updated in 2025 or 2026, and in 2026
Anthropic announced a change to how subscription plans cover `claude -p`, then paused it. Read the
current text through the links before you rely on any of it, and ask a lawyer if your use depends
on it.

aidd is not affiliated with, endorsed by, or sponsored by any vendor named here. Their product names
are their trademarks.

## What aidd Does With Each Vendor

aidd reaches a model in one of three ways (see [backends.md](./backends.md)):

- **An external agent CLI** (`claude-code`, `codex`, `grok`, `kilocode`, `cline`, `opencode`). aidd
  starts the vendor's own binary (`claude`, `codex`, `grok`, `kilo`, `cline` or `opencode`) as a
  child process on your machine, non-interactively, in that CLI's documented headless mode. You
  install the CLI from its official source and sign in to it yourself. aidd doesn't ship, patch or
  wrap the binary, and it never reads, stores or forwards the CLI's sign-in: the CLI uses whatever
  login or key you gave it.
- **aidd's own agent loop** (the `native` backend with its `zhipu`, `xai` or `openai` provider, and
  the `openai` backend, which is that loop preset to OpenAI). aidd calls the provider's
  OpenAI-compatible API itself, with the API key you set in your environment or config.
- **A local model server** (`ollama`, `lmstudio`). No vendor account is involved. At the default
  addresses (`http://localhost:11434/v1` and `http://localhost:1234/v1`), aidd sends its model
  calls to a server on your own machine.

In every case the account, key and plan are yours. aidd itself runs locally, for you: it never
pools credentials, shares capacity between people, resells access or runs a hosted service. Sharing
your sign-in, subscription or key with other people, or reselling access, is what the vendor terms
below forbid or limit. Building your own application on a vendor's API and offering it to your own
users is a different case, which some API agreements allow under their conditions, such as OpenAI's
[Services Agreement](https://openai.com/policies/services-agreement/) (§2.2) for "Customer
Applications". If you put aidd behind anything other people use, read the agreement for your
account type first.

Each model call carries repository content (source, records and prompts) to the model behind it.
For the native loop, aidd sends that call to the provider you configured. An external CLI makes its
own calls, to wherever it is set up to send them, and its network activity is outside aidd's
control ([what-aidd-modifies.md](./what-aidd-modifies.md#agent-backends-and-network) has aidd's
other network activity). A local server decides for itself what it connects to. Whichever provider
the content reaches, its data terms apply to it, including whether it trains on that content and
how long it keeps it.

## Anthropic (Claude Code)

- **License:** Claude Code is not open source. Its
  [license](https://github.com/anthropics/claude-code/blob/main/LICENSE.md) says "Use is subject to
  Anthropic's Commercial Terms of Service."
- **Which terms:** the [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) cover Free,
  Pro, Max and Ultra plans, and the [Commercial Terms](https://www.anthropic.com/legal/commercial-terms)
  cover Team, Enterprise and API keys. The [Usage Policy](https://www.anthropic.com/legal/aup)
  (effective November 12, 2026) applies to both.
- **Signing in:** Anthropic's
  [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) bars third-party
  developers from offering Claude.ai login or routing requests "through Free, Pro, Max, or Ultra plan
  credentials on behalf of their users". It also says this doesn't prevent "an end user from signing
  in to the unmodified Claude Code binary with their own Claude subscription". aidd does the second:
  it runs your unmodified `claude` under your own sign-in. No published text names a local tool
  launching that binary for you, so that reading is ours, not Anthropic's.
- **Usage:** the same page says plan limits "assume ordinary, individual usage". Headless `claude -p`
  is a [documented feature](https://code.claude.com/docs/en/headless), and Anthropic's
  [help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
  says `claude -p` use draws from your plan's limits. For long unattended runs, an API key under the
  Commercial Terms is the clearer fit.
- **Data:** on Free, Pro, Max and Ultra plans, your data is used to improve future Claude models
  only when your data setting allows it. Under commercial terms, Anthropic doesn't train on code or
  prompts sent to Claude Code "unless the customer has chosen to provide their data to us for model
  improvement", for example through its Developer Partner Program, which an organization admin opts
  into. See [data usage](https://code.claude.com/docs/en/data-usage).

## OpenAI (Codex CLI and the OpenAI API)

- **License:** Codex is [Apache-2.0](https://github.com/openai/codex/blob/main/LICENSE).
- **Signing in:** Codex accepts a ChatGPT sign-in or an API key. OpenAI's
  [auth docs](https://learn.chatgpt.com/docs/auth) say "API keys are still the recommended default
  for automation". Its [non-interactive guide](https://learn.chatgpt.com/docs/non-interactive-mode)
  describes a CI/CD workflow that runs on ChatGPT-managed auth, to use "only if you specifically
  need to run as your Codex account" and not "for public or open-source repositories". For an API
  key in automation, the same guide says not to set `OPENAI_API_KEY` or `CODEX_API_KEY` for a whole
  job, since build scripts, tests and dependency hooks in that job could read it. Give the key only
  to the step that runs Codex, with no untrusted code in that process environment. The same applies
  if you ever run aidd on a shared machine or a CI runner.
- **Terms:** the [Terms of Use](https://openai.com/policies/terms-of-use/) and the
  [Services Agreement](https://openai.com/policies/services-agreement/), both in force since January
  2026, bar sharing credentials, reselling access, transferring API keys and getting around rate or
  usage limits. The Terms of Use also list "Automatically or programmatically extract data or Output"
  among the things you can't do. OpenAI documents `codex exec` for scripts, and doesn't say how that
  clause applies to it.
- **Data:** API data isn't used for training by default. Plus and Pro Codex conversations may be,
  unless you turn training off.

## xAI (Grok Build and the xAI API)

xAI's legal pages are now published as SpaceXSI.

- **Which CLI:** the `grok` backend drives the official
  [Grok Build](https://github.com/xai-org/grok-build) CLI, which is Apache-2.0. It isn't the
  community `grok-cli` project.
- **Headless use** is documented in Grok Build's own
  [headless guide](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md).
- **Terms:** the [consumer terms](https://x.ai/legal/terms-of-service) (updated October 27, 2026) bar
  sharing your account and allow xAI to set rate limits. The
  [Acceptable Use Policy](https://x.ai/legal/acceptable-use-policy) (effective August 14, 2026) bars
  "unauthorized automated or non-human means" of access without defining "unauthorized". The API is
  covered by the [Enterprise terms](https://x.ai/legal/terms-of-service-enterprise), under which xAI
  doesn't train on your content. They set a default retention period for it, with contractual, legal
  and safety exceptions, in §3.
- **Open question:** no published text says whether a tool driving `grok` under an account sign-in
  counts as authorized automation. An API key under the Enterprise terms avoids the question.

## Kilo Code (`kilo`)

- **License:** the CLI is [MIT](https://github.com/Kilo-Org/kilocode/blob/main/LICENSE), a fork of
  opencode. Its README documents `kilo run --auto` as "built for CI/CD pipelines".
- **Terms:** Kilo's [terms](https://kilo.ai/terms) (updated November 2, 2026) cover its hosted
  gateway, credits and seats. A seat "may not be shared or pooled", and each model provider's own
  terms also apply. They say nothing about headless use of the CLI.

## Cline (`cline`)

- **License:** [Apache-2.0](https://github.com/cline/cline/blob/main/LICENSE).
- **Terms:** Cline's [terms](https://cline.bot/tos) (last modified September 25, 2025) bar automated
  access that sends more requests "than a human can reasonably produce", along with selling API keys,
  reselling and sharing credentials. With your own provider keys, Cline says it "does not receive or
  store" your tokens or code, and that provider's terms apply instead.

## opencode (`opencode`)

- **License:** [MIT](https://github.com/anomalyco/opencode/blob/dev/LICENSE).
- **Terms:** opencode's [terms](https://opencode.ai/legal/terms-of-service), in force since November
  25, 2026, say its open-source software is governed "exclusively" by the repository license.
  The hosted service bars reselling or making "any account, API key, credentials, or Credits,
  available to any third party", and allows request-rate limits. Third-party model providers' own
  terms apply.

## Zhipu (Z.ai GLM)

- **Which endpoint:** aidd's native loop calls Z.ai's general API at `https://api.z.ai/api/paas/v4`
  by default. Z.ai's GLM Coding Plan has a separate endpoint, `https://api.z.ai/api/coding/paas/v4`,
  for the coding tools it lists.
- **Which key, and how it's billed:** Z.ai's
  [API key guide](https://docs.z.ai/devpack/notice/api-key-management) says that "starting October
  16, 2026, API keys for the standard model API and GLM Coding Plan are managed separately". A
  Standard key is billed to "your account balance or applicable usage bundles". For a Standard or
  Coding Plan key issued since then, "changing the endpoint does not change the key's billing type".
  An older key labeled Compatible "retains its existing calling behavior and billing rules": on the
  general endpoint it gets standard API billing, which "may deduct from your account balance even
  while plan quota remains". So the native loop wants a Standard key.
- **Coding Plan terms:** Z.ai's
  [subscription terms](https://docs.z.ai/legal-agreement/subscription-terms) (§4, no date shown)
  say Coding Plan quota is "only used within officially supported tools", and not for "directly
  invoking model APIs from your own applications". aidd's native loop isn't on Z.ai's
  [supported tools list](https://docs.z.ai/devpack/tool/others), so don't give it a Coding Plan key.
  Claude Code, Codex, OpenCode, Cline and Kilo Code are on that list. So if you want to use a Coding
  Plan, set it up in one of those CLIs and run aidd through that backend.
- **API terms:** Z.ai's [API terms](https://docs.z.ai/legal-agreement/terms-of-use), last updated on
  April 14, 2026, bar sharing or exposing your key, and say API customers' content isn't used to
  improve the service unless they agree.
- **Errors:** some refusals can come back as HTTP 429, the same status as a rate limit. Z.ai's
  [error codes](https://docs.z.ai/api-reference/api-code) list no balance or usage bundle (1113) and
  a key limited to another package (1315) as 429, and no permission (1220) as 403. They don't say
  which a Coding Plan key gets on the general endpoint. aidd reads the code from the error body: a
  native run that gets 1113, 1309 (plan expired), 1311 (model not in the plan), 1314 (enterprise
  package expired) or 1315 ends with that code and Z.ai's message, since no wait clears it. In a
  native run, any other Zhipu 429 is still a rate limit, which the orchestrator backs off and
  retries within the run's budget, and an exhausted weekly limit (1310) ends the run after an hour.
  Direct AI doesn't take that path.
- **Other platforms:** this covers Z.ai international (docs.z.ai) only. Zhipu's mainland platform
  (open.bigmodel.cn) has its own terms.

## Local Models (Ollama and LM Studio)

No vendor account is involved. At the default local addresses (`http://localhost:11434/v1` for
Ollama, `http://localhost:1234/v1` for LM Studio), aidd sends its model calls to a server on your
own machine. That address says only where aidd's calls go. What the server itself connects to, such
as model downloads, is up to the server, and aidd's other network activity is listed in
[what-aidd-modifies.md](./what-aidd-modifies.md#agent-backends-and-network). If you point either
provider's `baseUrl` at another host, your requests and repository content go to that host. The
model you load comes with its own license, so check it before you use the model's output
commercially.
