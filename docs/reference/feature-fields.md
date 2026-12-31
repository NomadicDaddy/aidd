# Feature Fields

aidd tracks planned and completed work with project-local feature files:

```text
.aidd/features/<feature-id>/feature.json
```

The directory name must match `id`. The validator reports an issue when a base feature's `id`
differs from its directory name, and audit findings (those carrying `auditSource`) are validated
the same way. Keeping them aligned keeps filters, roadmap mapping, and web views predictable.

`directory` is not an on-disk field. The loader stamps it with the containing directory name after
reading, and the writer strips it again before serializing, so it appears in API payloads and
in-memory records but never in `feature.json`. Writes preserve the formatting a record already had:
a file the project keeps in its prettier-canonical form (sorted keys, tabs) is rewritten that way,
and one that was never formatted keeps 2-space JSON.

## Required Fields

The runtime accepts permissive JSON, but these fields are the operational contract for base
features:

| Field          | Type       | Purpose                                                                                                                                                |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`           | `string`   | Stable feature identifier. Prefer clean slugs such as `run-console`.                                                                                   |
| `title`        | `string`   | Human-readable summary used in prompts and UI lists.                                                                                                   |
| `description`  | `string`   | Short explanation of the intended behavior or fix.                                                                                                     |
| `category`     | `string`   | Grouping for status summaries and dashboard views.                                                                                                     |
| `dependencies` | `string[]` | Refs that must be `completed` with `passes: true` before this feature is picked. A ref resolves against either a feature's `id` or its directory name. |
| `status`       | `string`   | Work state. See status values below.                                                                                                                   |
| `passes`       | `boolean`  | Whether the feature has been implemented and verified.                                                                                                 |

`dependencies` should be present even when empty. Some older files omit optional fields, but new
features should use the full contract above.

## Accepted ID Shapes

The live validator (`shared/src/metadata/features/types.ts` defines the ID pattern;
`shared/src/metadata/features/validation.ts` implements the checks) accepts these ID forms:

| Shape                          | Use                                                      |
| ------------------------------ | -------------------------------------------------------- |
| `clean-descriptive-slug`       | Preferred base-feature format.                           |
| `feature-<digits>-<slug>`      | Dated feature format. Consolidate to a clean slug later. |
| `spernakit-<digits>-<slug>`    | Template-originated feature IDs.                         |
| `remediation-<slug>`           | Remediation work without a date stamp.                   |
| `remediation-<digits>-<slug>`  | Dated remediation work.                                  |
| `audit-<type>-<digits>-<slug>` | Audit findings generated from an audit run.              |

Avoid generic `feature-` prefixes for new base features. Consolidation should rename prefixed base
features to clean slugs.

## Status and Passes

Current valid statuses are:

| Status                | Meaning                                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `backlog`             | Approved work that an agent may select.                                                                                                      |
| `in_progress`         | Work already started; selected before normal backlog items.                                                                                  |
| `completed`           | Implemented and verified; should have `passes: true`.                                                                                        |
| `waiting_approval`    | Waits on a person's decision: planned work beyond the MVP milestone, born parked, or a question an agent could not answer itself.            |
| `blocked`             | A run or its agent parked it on a named condition. Its `blockingContext` names the kind and, in `waitsOn`, who or what clears it. See below. |
| `awaiting_acceptance` | Done, reviewed and on main, and waiting only on a named person's acceptance. Its `acceptanceContext` says who and what is owed. See below.   |
| `deferred`            | Recorded scope the owner has set aside. See below.                                                                                           |

No run selects a `waiting_approval`, `blocked` or `awaiting_acceptance` record. All three count as
open work and hold their milestone open, and each has its own count.

A `blocked` record's `blockingContext` must carry a `kind` and a non-empty `waitsOn` sentence;
validation and every store write refuse one without them. The kinds are:

- `failed-gate`: a completion a red gate kept from committing. It returns to `backlog` by itself
  once a later coding run ends green with its work committed.
- `blocked-verification`: a live verification that never ran, admitted in a completion claim or stated
  by the agent that parked the record itself.
- `blocked-work`: the agent parked the record because something stopped it, and named no check. Its
  own words are in `outputExcerpt`.
- `flailing`: a run stopped after repeated non-productive iterations.
- `verification-recovery`: a completion whose active verification timed out.
- `held-for-review`: the run's commits are held on a branch for review. "Land it"
  on the session's page lands that branch and completes the record. By hand it takes `aidd land`,
  then `aidd land --complete`.

A person returns a blocked record to `backlog`, revises it or drops it. From the Features tab or the
Dashboard queue a blocked record can be returned to `backlog`, which removes its park, or deferred;
a held one can't be moved there at all. Approval applies only to `waiting_approval`, so the approve
route answers 409 for the other two parked statuses. A record a run parked before `blocked` existed
may still be `waiting_approval` with a park kind, or none, and stays valid until its project's
one-time move. Until then a `waiting_approval` park of the `failed-gate` kind still returns to
`backlog` by itself.

When an agent parks the record its coding run selected, aidd writes the `blockingContext` from the
agent's last words, and keeps the status the agent set. A completion claim that says a required live
verification never ran is different: aidd rejects it and makes the record `blocked`, unless the record
is at `waiting_approval`, which it keeps. Words the agent quotes don't count as saying so. In any other
mode the agent writes the context itself.

An `awaiting_acceptance` record carries an `acceptanceContext`: `acceptor`, `owed` (the acceptance
due, such as native acceptance in a named CLI, an installed-window check, a live update or a
real-account run), `commits` and `gate`. It is completed only with
`aidd records close --accepted-by <who> --evidence <text>`, which writes `acceptance` (`by`, `at`,
`evidence`) beside the context. The context stays with the record through every later change: the
store and `aidd records change` refuse a write that drops it, by unset or patch, in one step or
two, and a completed record that carries one must carry its `acceptance` too. So neither the panel,
a records change nor any other writer can complete it without the acceptance. A record sent back
for rework still owes its acceptance, so no run selects it; if an agent marks it completed anyway,
the run writes it back as `awaiting_acceptance` and counts no completion for it. The panel refuses every inline change to a record
awaiting acceptance.

A `deferred` record is kept with its spec and its milestone, but it is not work:

- A run never selects it, and a run that edits it into or out of `deferred` has the status put back
  when the iteration ends. Only a person sets or clears it, from the Features tab or by editing the
  record.
- It is not counted as open, failing, dependency-blocked or waiting on approval. It has its own
  count.
- It is out of the progress figures the panel shows: the project's feature total, its percentage,
  and each milestone's fraction are measured against planned work, with the deferred count shown
  beside them. A milestone whose only record is deferred shows the deferred count alone
  ("1 deferred"), with no fraction.
- It does not hold its milestone open: the roadmap gate treats a milestone whose only unfinished
  records are deferred as done.
- A feature that depends on a deferred record stays dependency-blocked, because the dependency is
  not complete.
- From the Features tab, a backlog record, one waiting on approval or a blocked one can be
  deferred, and a deferred record can only be returned to `backlog`. Both are refused while a run
  is active in the project: a run restores any record that crossed into or out of `deferred`
  during its iteration and cannot tell a person's change from an agent's, so the change waits until
  the run ends.
- An audit that reports a finding whose record is deferred does not file it again. It is the same
  unresolved finding, not one that came back.

Validation rejects `passes: true` on any status other than `completed`. Completed audit findings and
remediations with `passes: true` must also carry a non-empty `notes` resolution explaining how
the issue was closed. Normal completion requires both metadata and the selected agent's final structured
result to agree. A missing-marker recovery can accept completed metadata only after attributing
uncommitted source paths to the run, passing the project's quality gate, and committing that work;
see [Completion recovery](./what-aidd-modifies.md#git).

When `.aidd/roadmap.json` exists, every feature directory must be assigned to a milestone the
roadmap defines. `--check-features` raises a hard issue for a feature directory that is unmapped or
that names a milestone the roadmap does not define, and a warning when the roadmap references a
feature directory that no longer exists.

## Common Optional Fields

The schema passes through extra fields so features can carry richer context. Common fields include:

| Field                 | Type                 | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `priority`            | `number \| string`   | The feature's own rank: lower values sort earlier among the features its milestone admits. aidd seeds a record filed without one from its milestone and never rewrites it afterwards. A missing `priority` sorts as 999.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `spec`                | `string`             | Acceptance criteria or remediation steps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `affectedFiles`       | `string[]`           | Files affected by the work, project-root-relative. Optional while open; expected once `completed`. When a coding run that completed the feature ends successfully, aidd adds the files the run's own commits changed and drops listed paths no longer on disk (a listed glob is kept); a completion with no file aidd can attribute keeps no list, and check-features warns. Otherwise `document-changes` stamps it from the diff. Also a duplicate-detection key for audit findings and `doc2feature`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `model`               | `string`             | Model hint or provenance.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `notes`               | `string \| string[]` | Resolution or revision history. Readers accept a single string; writes produce arrays.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `summary`             | `string`             | Completion summary or short result note.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `blockingContext`     | `object`             | Why the feature was parked: `commands`, `outputExcerpt`, `parkedAt`, `reason`, and optional `outcomeStatus`, `kind`, `waitsOn` and `kept`. `kind` and `waitsOn` are required while the record is `blocked`. `kept` (`ref`, `commit`, `parent`, `runId`) points at the uncommitted work, or the commits the branch it started from did not hold, that a run's teardown kept on `refs/aidd/kept/<run id>` for this record; writing it never changes the record's status, and a record that had no blocking context gets one whose `reason` names the ref, except a record waiting for approval, which gets none. A held park is not given a pointer either; a record left without one is named under `keptPointerUnwritten` in the run's `runs.jsonl` line, and the ref is still found from its trailers. `kind` names why a run parked it (see the statuses above), and `waitsOn` says who or what clears it. A `failed-gate` record returns to `backlog`, with a note, once a later coding run ends green with its work committed; every other park, and one with no `kind`, waits for a person. Written at parking time for the decision queue and the next run's agent; a fresh park overwrites the previous one. The run writes it after the agent has finished, so in a project that tracks `.aidd/` the run commits that record itself (`chore(aidd): record run metadata`) rather than leaving the worktree dirty behind it. |
| `acceptanceContext`   | `object`             | What a record waiting for acceptance waits on: `acceptor`, `owed`, `commits` and `gate`. Required while `awaiting_acceptance`, and kept through later status changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `acceptance`          | `object`             | The acceptance given (`by`, `at`, `evidence`), written by `aidd records close --accepted-by --evidence`. Required on a completed record that carries an `acceptanceContext`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `createdAt`           | `string`             | ISO timestamp for creation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `updatedAt`           | `string`             | ISO timestamp for last feature metadata change. For a feature a coding run completes, aidd sets it to the same instant as `completedAt` when the run ends successfully.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `completedAt`         | `string`             | ISO timestamp for entry into `completed`. Stamped by `writeFeature`, cleared on reopen. A value the write supplies is kept as given, with one exception: for the feature a coding run completed and aidd accepted, aidd writes its own clock at the run's successful end, replacing any date the agent wrote. A run that fails, stops, parks or flails leaves both dates as the agent left them. Distinct from `updatedAt`, which is the last metadata write of any kind and drifts days past the finish.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `branchName`          | `string`             | Optional branch hint for the work.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `skipTests`           | `boolean`            | Advisory hint; verification should still be explicit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `reasoningEffort`     | `string`             | Native/Codex-style reasoning effort hint.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `thinkingLevel`       | `string`             | Claude-style reasoning hint.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `requirePlanApproval` | `boolean`            | Whether a generated plan needs human approval.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `planSpec`            | `object`             | Stored generated plan metadata.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `spernakit_version`   | `string`             | Marks a feature as template-owned. Preserve it in derived copies: it records the release where ownership originated, not the latest template version. App-owned features and remediation records must not add it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `shippedVersion`      | `string`             | Internal project version that first delivered this feature. `document-changes` stamps it on the records a merge that changes shipped behavior completes, with a dated revision note in `notes`; a later revision never moves it, and its note names the later release instead (Steward #73604). aidd never infers it: a completed feature without one is left where it is by the milestone auto-place repair. A completed record that no user receives carries `shipsNothing` instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `shipsNothing`        | `string`             | Why a completed record has no `shippedVersion`, in a few words: only checks, tests or development tooling changed, which users never receive. Set it with `aidd records close --ships-nothing "<why>"`, or on a record already completed with `aidd records change --set`. Only a completed record can carry it, never beside a `shippedVersion`, and reopening the record removes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

check-features reports a `createdAt`, `updatedAt` or `completedAt` more than 10 minutes in the
future, one that doesn't parse as a date, and a `createdAt` later than its `updatedAt`. On a
template-owned record (one with `spernakit_version`) the last two are warnings, since a derived app
can't edit it. A `completedAt` earlier than `createdAt` is valid: `createdAt` dates the record and
`completedAt` the work, so a backfilled record can have its work completed first.

Records completed before `completedAt` existed, and records missing `createdAt`, can be backfilled.
`completedAt` comes from the runs ledger, then the earliest dated revision note, then `updatedAt`;
`createdAt` comes from `aiddReport.createdAt`, then the runs ledger. Preview with
`bun run features:backfill-timestamps -- --project-dir=<path> --dry-run`, then run it without
`--dry-run`. The script rewrites each changed `feature.json` with 2-space JSON, so finish with the
step it prints: `bunx prettier --write --ignore-path /dev/null ".aidd/features/*/feature.json"`,
then `bun run start -- --project-dir . --check-features`.

`notes` is optional on ordinary base features. Before appending, normalize missing/null to `[]`, a
string to `[existingString]`, and an array to a copy; preserve every existing string and persist the
result as an array. Readers must accept both persisted shapes because synced corpora contain both.

Alternate field names such as `acceptance_criteria` and `file_locations` may appear in derived
apps. Prefer `spec` and `affectedFiles` for new feature files.

The schema is passthrough, so other context fields are valid too;
[sample-feature-full.json](./sample-feature-full.json) additionally exercises `complexity`,
`imagePaths`, `tags`, and `textFilePaths`.

One field is refused: `assignedTo`. Every record belongs to its app's lead, so a record names no
owner of its own, and validation reports a record that carries the field until it is removed.

## Audit Finding Fields

Audit findings are feature files with additional metadata:

| Field           | Type     | Purpose                                                                                                                                                                                                                                                                                                           |
| --------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auditSource`   | `string` | Audit name such as `SECURITY`, `DEAD_CODE`, or `TECHDEBT`.                                                                                                                                                                                                                                                        |
| `auditSeverity` | `string` | Severity label such as `Critical`, `High`, `Medium`, or `Low`.                                                                                                                                                                                                                                                    |
| `fingerprint`   | `string` | Content fingerprint of the finding: `f1-` followed by 64 lowercase hex characters, derived from the audit name, title, and `affectedFiles`. Recognizes the same finding across audit runs; a finding needs both `fingerprint` and a non-empty `auditSource` to be dismissed or to append a findings-ledger event. |

When `auditSource` is present, the feature ID must start with `audit-` and match the directory name.
Normal coding mode skips audit findings unless a mode or filter explicitly includes them.

## Validation

Run the live validator from the target project root:

```powershell
bun run start -- --project-dir . --check-features
```

For aidd's own repository, this should report every `feature.json` as valid before metadata changes
are committed.

Validation distinguishes hard issues from warnings. Only issues fail the gate.

Beyond the per-field contract above, the collection-level checks that raise hard issues are:

- Two feature directories persisting the same `id`.
- A dependency ref matching no feature on disk, where the declaring feature is not yet complete:
  the ref can never resolve, so the feature can never be selected.
- A dependency cycle in which no member passes: every member is permanently unselectable.

Warnings never fail the gate; they flag conventions worth following. Eleven exist today:

- A `completed` feature with `passes: true` missing a non-empty `affectedFiles`: the changed
  files are knowable from the diff at completion time, so completed work should carry them.
- Open features (`backlog`, `in_progress`, `waiting_approval`, `blocked`,
  `awaiting_acceptance`) whose normalized titles duplicate each other: they likely represent the
  same item and should be consolidated.
- A literal `\n` in `title`, `description`, `spec`, or `notes` where a newline was meant: the text
  was escaped twice on its way into the JSON, so numbered criteria render as one unbroken line.
- A dependency ref matching no feature on disk where the declaring feature already passes: a stale
  reference rather than a live blocker.
- A dependency cycle with a passing member: selection still drains, but the declared edges
  contradict each other.
- A `roadmap.json` entry naming a feature directory that no longer exists.
- More than two features `in_progress`: selection resumes started work before any
  higher-priority backlog item, so each is named until one is finished or returned to backlog.
- A feature whose `notes` hold more than 3000 characters: it is due a `consolidate-features`
  notes trim, which shortens the history and keeps the current state.
- A feature whose `notes` name a copy under `.aidd/reports/records/` or
  `.aidd/reports/consolidation/` that is not on disk. Say in that note that the copy is no longer on
  disk, or name where it is kept. In an app built from Spernakit, the template's own records are left
  out: only the template can correct them.
- A `roadmap.json` milestone not named `MVP`, `vX.X` or `vX.X.X`. A milestone named `Deferred`
  gets its own warning: it is retired, so give each of its records the milestone it belongs in,
  with status `deferred` for work set aside.
- A completed feature placed in a milestone later than the release it can have shipped in: one
  whose `shippedVersion` maps to an earlier milestone, or an unstamped one in a milestone above
  the app's own version that is not the active milestone. A record that says in `shipsNothing` why
  nothing shipped is never reported.
