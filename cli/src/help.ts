export function printHelp(): void {
	console.log(`aidd

Usage: bun run start -- [OPTIONS]

Subcommands:
  new <github-url | owner/repo[#ref]> [--name NAME] [--root DIR]
      create a project from a GitHub template repo (degit semantics: fresh history)
  findings dismiss --project-dir DIR --feature ID --reason REASON [--note TEXT]
      dismiss a fingerprinted audit finding: one ledger event, then the feature dir is removed
      (reasons: already-handled, false-positive, not-worth-it, wrong-severity, other)
  records app|intake|change|close|fold|remove --project-dir DIR [--apply] [--expect PATH=SHA256]...
      change .aidd records through one audited command: check-only unless --apply, archived,
      validated, all files or none (aidd records --help lists each operation)
  stage --project-dir DIR [--skill ID]
      stage aidd's contract files into DIR/.aidd as a run would, then exit; no agent runs
  rest [set BACKEND --until WHEN [--reason TEXT] | clear BACKEND]
      list, set or end provider rests (a resting backend starts no new runs)
  leases [project-dir]
      list the feature leases held against a project (default: the current directory); read-only
  land --project-dir DIR --run ID [--apply --head SHA --expect-ref REF=SHA]
      land a run held for review (--hold) as a checked fast-forward; check-only unless --apply;
      afterwards --complete --head SHA completes its records; a hold already in its branch is closed

Key options:
  --cli native|ollama|lmstudio|openai|claude-code|opencode|kilocode|codex|cline|grok
  --project-dir DIR           project to operate on (required for a project run, with no default;
                              --director does not take it; the panel is bun run start:web)
  --spec FILE
  --stop-before-implementation
      finish initializer/onboarding after the persisted blueprint; do not start feature coding
  --max-iterations N
  --max-cost-usd N            warn (don't stop) when run cost exceeds N USD
  --max-tokens N              warn (don't stop) when run tokens (in+out) exceed N
  --timeout N
  --idle-timeout N
  --idle-nudge-timeout N
  --continue-on-timeout      continue after idle timeouts and transient provider errors (default)
  --no-continue-on-timeout   stop after timeout-style or transient provider failures
  --quit-on-abort N
  --dirty-tree-threshold N    skip run if working tree has more than N dirty files (default 50)
  --no-work-backoff-ms N      sleep N ms when an iteration finds no work (default 30000; 0 disables)
  --stop-when-done
  --no-stop-when-done
  --no-clean
  --ignore-rest               start the --cli backend even if it is resting (see: aidd rest)
  --todo
  --validate
  --in-progress
  --prompt "DIRECTIVE"
  --directive                execute the custom --prompt or selected --skill
  --directive-readonly       apply read-only intent to a custom directive
  --extract-structured       print the latest extracted iteration result and exit
  --extract-batch            print all extracted iteration results and exit
  --init-git-after-scaffold  initialize Git after creating the project scaffold
  --skill SKILL_ID [--skill-args "ARGS"]
  --skill-intent review-only|apply-changes
                              execution intent of a --skill run (default review-only)
  --audit AUDIT[,AUDIT]
  --audit-model MODEL
  --audit-all
  --audit-live-tree          opt out of default audit worktree isolation; warns in the run record
  --triumvirate --secondary-cli CLI --overseer-cli CLI [--exec-cli CLI]
      when --exec-cli is omitted, execution uses the overseer CLI/model.
  --secondary-model MODEL --overseer-model MODEL --exec-model MODEL
  --complexity-tiering        low-complexity features skip the secondary+overseer stages
                              (single planner straight to execution; triumvirate runs only)
  --consistency-gate          overseer validates the plan vs spec.md/assertions.md/feature.json;
                              contradictions abort, smaller gaps are injected into execution
  --model MODEL
  --code-model MODEL
  --reasoning-effort none|minimal|low|medium|high|xhigh|max
  --thinking | --no-thinking
  --thinking-level low|medium|high
  --simulation                no provider call on native, ollama, lmstudio and openai only;
                              an external CLI backend still runs a real, billable session
  --director --fleet-summary PATH --director-output PATH
  --director-context PATH
  --suggestion-schema PATH
  --interview [FILE]
  --web [--port N]
  --mcp                      run the MCP server over stdio (requires --web backend running)
  --config-matrix            print effective config defaults without applying override flags
  --filter-by FIELD --filter VALUE
  --milestone VALUE
  --feature VALUE
  --audit-findings [SOURCE]  coding sweep: include approved category-Audit findings in
                             selection (default off), optionally narrowed to one audit SOURCE
  --check-features           validate feature records; no agent, nothing outside .aidd/ changes,
                              and one entry is appended to .aidd/runs.jsonl like any run
  --check-artifacts          report artifact presence and age; writes .aidd/.artifacts-check.json
                              and appends one .aidd/runs.jsonl entry
  --write-allowlist PATH[,PATH]  backend writes outside these relative paths fail the run (exit 76).
                             In a run's own worktree they are reverted and retried once first.
                             In the live tree nothing is reverted and there is no retry; only
                             paths its tool calls named, or its destructive git commands
                             discarded, count, and other changes are kept and reported
  --tools-root DIR           bound a native run's tools by DIR rather than the project directory;
                             set by aidd's scheduler for a run with no project, never by hand;
                             its bash needs a git with config-defined hooks (Git 2.54 or later)
  --worktree                 run execution in an isolated git worktree (branch aidd/run-<id>);
                             coding merges on success; audits isolate by default and never merge
  --hold                     with --worktree, a coding, validate or directive run keeps its commits
                             on its branch in a locked worktree for review instead of merging;
                             land it with aidd land
  --hold-session ID          with --hold, the pipeline session whose later steps may join the hold;
                             set by aidd's pipelines, never by hand
  --hold-run ID              with --hold-session, join the hold that run created: work on its branch
                             in its worktree, on top of the earlier steps
  --stop
  --version
  --help                     show this help and exit
`);
}
