## aidd Artifact Creation/Refreshing

Skills are the aidd-local directive catalog. Each lives at
`skills/<id>/SKILL.md` with optional support files. Recipes invoke them with
`stepType: "skill"`. Recipe `aidd-cli` steps inherit the selected launch target,
which wins over any backend, model, or reasoning effort pinned in the step's own config; the
step config applies only to the fields the launch selection leaves unset.

`bun run start -- --project-dir <app> --check-artifacts` writes `.aidd/.artifacts-check.json` from the
project assertion catalog (`collectArtifactStatuses` in `shared/src/metadata/store/artifacts.ts`).
Only the `required`/`recommended`/`optional` rows below are part of that catalog; those are the
only valid `ArtifactSeverity` values. The remaining rows document related `.aidd/` artifacts and
how they are refreshed, but they are not checked by `--check-artifacts`.

## The artifact catalog and the ignore file

**This table is the complete catalog: every `.aidd/` path aidd recognizes has exactly one row.**
That is broader than "paths aidd writes" — `aidd.config.json` is only ever read by aidd (the
matching writer targets the user config), and `roadmap.md` is hand-authored. If aidd starts
recognizing a new path, it gets a row here first.

**The policy: no `.aidd/` path is committed, in any repository** (Phillip, 2026-10-24, #21448).
Project metadata lives on disk only. aidd reads and writes it there and never needs it from Git:
not for a run, a fresh clone or CI. A repository that tracks any of it ends up with history to
scrub, and the blueprint sits beside generated reports, run state and secrets that must never be
published. A repository following the standard below commits nothing under `.aidd/`. One that
still tracks some records, or does not ignore `.aidd/`, is not yet following it, and there aidd's
run-end metadata commit can commit eligible `.aidd/roadmap.json` and `feature.json` records that
changed during a run, whoever changed them (see [Run metadata commit](./what-aidd-modifies.md#git)).
The fix is to ignore `.aidd/` and stop tracking those records.
`scaffolding/.gitignore` therefore ignores `/.aidd/` wholesale with one rule, and
`bun run check:artifact-parity` enforces exactly that: one wholesale rule, no per-path `.aidd/`
rules beside it, and a known class on every row. It cannot prove the table lists every path aidd
touches; adding the row remains a manual step when adding a writer or reader.
`bun run check:fleet-aidd-entries` checks the same rule in every repository on disk.

The class no longer decides Git disposition. It records what the artifact is:

| Class                               | Meaning                                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `required`/`recommended`/`optional` | Durable blueprint, and checked by `--check-artifacts`.                                                          |
| `tracked`                           | Durable blueprint, not part of the assertion catalog.                                                           |
| `runtime`                           | Meaningful only for the run that wrote it.                                                                      |
| `generated`                         | Reproducible by re-running its producer.                                                                        |
| `secret`                            | Confidential operator configuration; credential-like values must not be published even when ignored at runtime. |

Prompts update required metadata on disk, never commit it, and never force-add a path the target's
ignore rules match. A completion marker may follow an ignored-metadata-only update when no source
changes remain uncommitted. A repository that still tracks `.aidd/` from before #21448 keeps its
files on disk when it stops tracking them (`git rm -r --cached .aidd`); its history still holds the
old commits until someone deliberately scrubs it, and the pre-push history guard refuses to publish
them.

`secret` stays a separate class from `generated`: a lost `generated` file can be regenerated,
whereas the harm from a disclosed `secret` is not undone by deleting the file afterward.

The check result records `phase`, `preOnboarding`, and `staleThresholdDays` (30) alongside the
per-artifact statuses. Missing **required** artifacts are informational until the project reaches
the `coding` phase (a fresh ingest has no `spec.md` yet because onboarding creates it later), so
the check only fails on missing required artifacts once `phase` is `coding`.

`MATURITY_INVOCATIONS` in `shared/src/metadata/maturity-invocations.ts` covers only artifacts in
the maturity ladder. For each covered artifact, the refresh process below starts with the same
skill, audit, feature-creation, profile, or manual action exposed by the maturity UI. Other catalog
rows document non-maturity producers and are intentionally absent from that invocation map.

`skill:refresh-project-artifacts {app}` is the umbrella maintenance workflow. It reads both tables
below at runtime, follows each documented process when its inputs exist, and records protected,
manual, or not-applicable outcomes where mutation would be unsafe or fabricated. Recipe
`reconcile-project-artifacts` invokes that skill and then runs `check-artifacts` as final validation.

| Artifact                             | Severity    | Refresh Process                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONTEXT.md`                         | required    | Follow the Context maintenance procedure in `docs/reference/external-skills.md`                                                                                                                                                                                                                                                         |
| `.aidd/spec.md`                      | required    | `skill:review-or-create-doc {app}/.aidd/spec.md`                                                                                                                                                                                                                                                                                        |
| `.aidd/assertions.md`                | recommended | `skill:review-or-create-doc {app}/.aidd/assertions.md`                                                                                                                                                                                                                                                                                  |
| `.aidd/project-structure.md`         | recommended | `skill:review-or-create-doc {app}/.aidd/project-structure.md`                                                                                                                                                                                                                                                                           |
| `.aidd/project.md`                   | recommended | manual edits only; project-local overrides and goals                                                                                                                                                                                                                                                                                    |
| `.aidd/roadmap.json`                 | recommended | `skill:update-roadmap {app}`; aidd writes resolved dependency IDs during run-end metadata reconciliation and leaves each feature's own `priority` untouched                                                                                                                                                                             |
| `.aidd/roadmap.md`                   | tracked     | manual edits only; human-readable companion to `roadmap.json`, which is the machine source of truth. No skill writes it                                                                                                                                                                                                                 |
| `.aidd/project-profile.json`         | recommended | Maturity profile action infers and writes the profile; the control panel can then apply explicit assurance-profile edits                                                                                                                                                                                                                |
| `.aidd/screen-map.md`                | recommended | `skill:update-screen-map {app}`                                                                                                                                                                                                                                                                                                         |
| `.aidd/testing-scenarios.md`         | recommended | `skill:testing-scenarios {app}`; seeds a missing catalog, augments an existing one by default, or rewrites only under explicit `--mode refresh`                                                                                                                                                                                         |
| `.aidd/questions.md`                 | optional    | `skill:onboarding-interview {app}`                                                                                                                                                                                                                                                                                                      |
| `.aidd/responses.md`                 | optional    | `--interview` mode response index                                                                                                                                                                                                                                                                                                       |
| `.aidd/responses/`                   | optional    | `--interview` mode response files                                                                                                                                                                                                                                                                                                       |
| `.aidd/features/*/feature.json`      | tracked     | Maturity opens the feature-creation flow; audits and the specialized `feature-coverage-audit`, `bug2feature`, `doc2feature`, `ui-redesign-planner`, and template-refactor workflows create records, while `feature-review` reconciles them                                                                                              |
| `.aidd/deployment.md`                | tracked     | `skill:deployment-readiness {app}` (maturity `shipped` stage)                                                                                                                                                                                                                                                                           |
| `.aidd/CHANGELOG.md`                 | tracked     | `skill:document-changes {app}`; coding sessions may also append entries                                                                                                                                                                                                                                                                 |
| `.aidd/todo.md`                      | tracked     | `--todo` mode (`cli/src/modes/todo.ts`); absence is not an error                                                                                                                                                                                                                                                                        |
| `.aidd/notes.md`                     | tracked     | Free-form scratch pad, edited from the control panel; never machine-written                                                                                                                                                                                                                                                             |
| `.aidd/diary/`                       | tracked     | written by `skill:diary-entry`; one file per calendar day at `YYYY/MM/DD.md`, idempotent                                                                                                                                                                                                                                                |
| `.aidd/specs/`                       | tracked     | Hand-written project documents that records cite: dated design specs (`{YYYY-MM-DD}-{slug}/`), guides, decision records, plans and interview transcripts. Never written by aidd; app-specific documents go here, not loose in `.aidd/`                                                                                                  |
| `.aidd/maturity.json`                | tracked     | Maturity waivers (`MATURITY_SKIP_FILE`): `skip` with `reasons` for not applicable, `deferred` for decisions                                                                                                                                                                                                                             |
| `.aidd/audit-profile-overrides.json` | tracked     | Per-project audit ↔ profile overrides; schema-validated                                                                                                                                                                                                                                                                                 |
| `.aidd/response-review.md`           | generated   | `interview` recipe; assessment of raw interview responses. Read back by `skill:doc2feature`                                                                                                                                                                                                                                             |
| `.aidd/remediation-review.md`        | generated   | `interview` recipe; assessment of remediation features. Read back by `skill:feature-review`                                                                                                                                                                                                                                             |
| `.aidd/feature-review-report.md`     | generated   | Written by `skill:feature-review` sessions; a report, not a blueprint                                                                                                                                                                                                                                                                   |
| `.aidd/audit-reports/*.md`           | generated   | Named, profile-applicable, and wrapper-driven audits run through audit mode; accepted reports persist through `writeAuditReport`                                                                                                                                                                                                        |
| `.aidd/reports/*.md`                 | generated   | skills and recipes that create session or sweep reports                                                                                                                                                                                                                                                                                 |
| `.aidd/screenshots/`                 | tracked     | Skill-controlled browser screenshots and short video evidence, grouped by `{YYYYMMDD}{ID}`. Automated crawler and release archives remain under the repository-root `screenshots/` directory                                                                                                                                            |
| `.aidd/evidence/`                    | tracked     | Verification evidence that sessions save and cite from records and reports: screenshots, logs and measurements, named by date as a `{YYYYMMDD}-{slug}/` folder or a single `{YYYYMMDD}-{slug}.png`. Gate inputs also sit here, such as the credential-disclosure baseline a check script reads                                          |
| `.aidd/_common/`                     | generated   | Shared modules copied in from aidd (`copyCommonModules`)                                                                                                                                                                                                                                                                                |
| `.aidd/audits/`                      | generated   | Audit definitions copied in from the local fleet catalog at `audits/`                                                                                                                                                                                                                                                                   |
| `.aidd/skills/`                      | generated   | Skill contracts and support files copied in from aidd when a skill is invoked (`copySkillContracts`); `bun run start -- stage --project-dir <app> --skill <id>` stages them, and the skill's `.aidd/docs/` references, without a run. aidd keeps every copy out of the run's commits (`staged-references.ts`)                           |
| `.aidd/docs/`                        | generated   | Root-relative files an invoked skill declares in `aidd-references` / `spernakit-references`, staged `<root>/<ref>` -> `.aidd/<ref>` by `stageCopies` and kept out of the run's commits. Every declared ref today lands here or under `.aidd/audits/`                                                                                    |
| `.aidd/.artifacts-check.json`        | generated   | `bun run start -- --project-dir <app> --check-artifacts`                                                                                                                                                                                                                                                                                |
| `.aidd/findings-ledger.jsonl`        | runtime     | Append-only audit-finding lifecycle ledger; fingerprints join emitted, suppressed, recurred, dismissed, and remediated events even after feature deletion                                                                                                                                                                               |
| `.aidd/runs.jsonl`                   | runtime     | aidd orchestrator run ledger, including the aidd version, Git revision, and dirty state captured when each run starts; older entries are read as `null` provenance and are not backfilled                                                                                                                                               |
| `.aidd/iterations/`                  | runtime     | aidd iteration extraction (`*.json`) and raw run logs (`*.log`)                                                                                                                                                                                                                                                                         |
| `.aidd/active-runs/`                 | runtime     | In-flight run state, including the run-start aidd version, Git revision, and dirty state                                                                                                                                                                                                                                                |
| `.aidd/.stop`                        | runtime     | The project-wide stop signal: `aidd --stop --project-dir <app>` writes it, and every run in the project honors it. The panel refuses a launch while it is pending for a live run and clears it once no run is left to consume it (`guardPendingProjectStop`)                                                                            |
| `.aidd/.stop-<runId>`                | runtime     | One run's stop signal (`runStopFilePath`): the panel's Stop writes it (`leaveStopRequest`, `requestCliRunStop`), only that run honors it, and it is removed when the run ends                                                                                                                                                           |
| `.aidd/reports/audit-setup/`         | runtime     | Evidence of the frozen dependency install an isolated audit runs in its worktree before it starts, when that worktree has a `package.json` (`prepareAuditDependencies`, `createAuditSetupEvidence`): `<runId>.json` with the command and its result, plus that install's stdout and stderr logs                                         |
| `.aidd/reports/artifact-refresh/`    | runtime     | A run's changed `testing-scenarios.md` that dropped or changed a scenario without documenting it (`checkScenarioCatalog`): saved here before aidd puts the earlier catalog back, so its additions can be reconciled                                                                                                                     |
| `.aidd/reports/consolidation/`       | generated   | Originals that notes trims before 3.14 copied to `<YYYYMMDD>-notes-trim/originals/`. Temporary, and may be cleaned up; newer trims use `.aidd/reports/records/`                                                                                                                                                                         |
| `.aidd/reports/records/`             | generated   | `aidd records`: a copy of each file an operation touched, with a manifest, so a failed apply can be undone. Temporary, and may be cleaned up                                                                                                                                                                                            |
| `.aidd/checkout-lease/`              | runtime     | The checkout lease, only when the project is not a Git repository (`resolveCheckoutLeaseDir`): a claim file for each run that may write to the checkout, removed when that run ends or once its process is gone. A Git checkout keeps it in its own Git directory instead                                                               |
| `.aidd/next-implementation.md`       | generated   | Optional hand-off note the `new-app-from-idea` recipe's validate step may write: the first dependency-ready MVP feature and the command that would start it, never run. A note, not a blueprint, so `--check-artifacts` does not look for it                                                                                            |
| `.aidd/runtime/`                     | runtime     | Transient pipeline state the web panel writes: per-session metrics at `pipeline-sessions/<id>/metrics.json` (`sessionMetricsDump`), refreshed after each top-level step and swept at boot (`sessionMetricsSweep`). `held` names the branch, head and worktree of a session that holds its work for review                               |
| `.aidd/tmp/`                         | runtime     | Audit scratch files an agent writes and removes within one run, such as the WATERMARK canary files; nothing reads them after the run                                                                                                                                                                                                    |
| `.aidd/aidd.config.json`             | secret      | Hand-authored project override, read-only to aidd (`readConfig`, `services/run/launchConfig.ts`). Provider definitions, credentials, channels, and listener access settings are ignored here; keep credentials in the environment, not this file. The `0o600` writer in `settingsService.ts` targets the **user** config, not this file |

Related non-aidd artifacts:

| Artifact                                         | Refresh Process                                           |
| ------------------------------------------------ | --------------------------------------------------------- |
| `docs/**`                                        | `skill:document-changes {app}`                            |
| Deploy config (`Dockerfile`, `wrangler.toml`, …) | `skill:deployment-readiness {app}` (fills gaps only)      |
| Release tags (`.git/refs/tags`)                  | `git tag` by the owner, or the `deploy` recipe on success |
