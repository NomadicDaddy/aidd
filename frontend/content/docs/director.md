# Director

The **Director** is aidd's fleet-level advisor. It looks across your configured fleet, produces recommendations, and can orchestrate work on your behalf.

## Cycles and suggestions

Run a **cycle** to have the Director analyze the fleet, optionally with a directive that focuses the analysis. A cycle produces **suggestions** without editing project trees itself:

- **Project-scoped** suggestions launch their named recipe as a pipeline session. Suggestions without a recipe launch a supervised run.
- **Fleet-wide** suggestions are advisory: they give direction but aren't launchable on their own.

The Director also offers **Completed findings to fold** when a project still has completed audit or remediation records. Its consolidation recipe carries lasting requirements into their owning features, records one-off changes in the changelog, and removes the completed finding records. Findings awaiting an owner decision or an upstream template fix remain visible until resolved.

The Director also recommends a **feature coverage audit** for a project that has no feature coverage report, or whose newest one (`.aidd/reports/feature-coverage-audit-YYYY-MM-DD.md`) is 30 or more days old. The audit fixes feature records, so the Director never launches it, in a cycle or from chat: start it with the suggestion's **Launch** button. A project audited within the last 30 days gets no such suggestion.

Dismiss a pending suggestion when you decide not to launch it, or after handling fleet-wide guidance. A completed cycle retires any still-actionable suggestions from older cycles before inserting its own.

Cycles can also start automatically from a built-in task on the **Scheduled** page called Director fleet cycle. The task is paused by default. Change its cadence, pause it, or resume it there; the Director page and Settings show its current state and link to it. Only one cycle runs at a time, so starting one by hand while another is running is refused, and an automatic occurrence that arrives during a cycle is recorded as skipped.

**Suggestion Auto-Launch** is a separate, off-by-default setting. When enabled, a cycle started by an automatic scheduled occurrence can launch eligible suggestions as soon as the cycle completes; manual cycles, including **Run now**, never auto-launch. Limits cover the number of launches per cycle, suggestion rank and risk, and the recipe allow-list. Eligibility also depends on project availability, active work, and working-tree state. The feature coverage audit is never auto-launched, even when the allow-list names it. A cycle can launch at most one suggestion per project. Recent Cycles records what was launched and why other suggestions were skipped.

## Director chat

Director chat can inspect the fleet and manage work for you: launch and inspect runs, stop or kill active runs, start cycles, and act on suggestions.

Chats persist as separate conversations. Start one with **New chat**, switch between them in the **Chats** rail, or delete one to discard it and its message history.

The Director receives the current recipe catalog and can inspect a recipe's exact steps before explaining or launching it. It does not launch a feature coverage audit suggestion: it leaves the suggestion pending and asks you to use **Launch**.

This guarantee covers the Director itself. A client that calls the launch API with your own credentials, such as the MCP `launch_suggestion` tool, launches the way the **Launch** button does, and is outside it.

By default the chat does not edit project files itself; changes flow through supervised runs. An opt-in setting allows direct project file and shell access if you want it. When no compatible tool-calling provider is configured, the chat falls back to a read-only, text-only reply.

## Director profile

The Director's behavior (CLI, model, reasoning effort, role, and instructions) comes from the **Director profile**, configured separately from any project's profile. A cycle runs on the profile's CLI, and Direct AI runs it only when that CLI is Native. Chat uses Direct AI whenever it's on, whatever the profile names, because its tools need it.
