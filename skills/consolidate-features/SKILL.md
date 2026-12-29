---
name: consolidate-features
description: "Consolidate any aidd-managed application's `.aidd/features` by folding completed audit and remediation findings into their source features and removing redundant finding files. Use for feature cleanup, deduplication, or sprawl reduction."
metadata:
    aidd-category: metadata
---

# Feature Consolidation

Analyze, consolidate, and clean up feature files for an application. Fold completed audit and remediation findings back into the original features that generated the issues, then remove the standalone finding features.

## Applicability

**This skill applies to every aidd-managed project**, whatever its stack — Astro sites, CLIs, libraries, Python services, and Spernakit-derived apps alike. The only requirement is a `.aidd/features/` corpus; nothing here reads application source code or assumes a framework.

The Spernakit rules below (template provenance, `spernakit_version`, upstreaming) are **conditional, not a precondition**. They engage only for features that actually carry a `spernakit_version` field. A project whose features carry none — the common case — simply has zero template features: every feature is app-owned and modifiable, and consolidation proceeds normally. Absence of Spernakit is never a reason to skip a consolidation run or report it as out of scope.

## Usage

```
consolidate-features [app] [--dry-run]
```

## Arguments

- `appname`: Name of the application directory under `<applications-root>/`
- `--dry-run`: Optional flag to only report what would change without modifying files

## Instructions

The goal is to ensure every fix, audit finding, and remediation spec is represented in the base feature files for the application, not in standalone remediation/audit features. After consolidation, if the original features were ever re-executed, they would produce correct output without needing a separate remediation pass.

### Phase 1: Discovery

1. **Locate all feature files** in `.aidd/features/*/feature.json`

    **Normalize optional `notes` before manipulating records.** The corpus contains all three
    valid shapes: a missing `notes` field, a single string, and an array of strings. Read and
    preserve those shapes without assuming array methods are available. If consolidation appends
    a note, normalize only at the write boundary: missing/null becomes `[]`, a string becomes
    `[existingString]`, and an array is copied as-is; then append the new note. Never drop or split
    an existing string while normalizing. Any helper script that maps, filters, spreads, or pushes
    `notes` must apply this normalization first. Phase 5a's notes trim is the only step that
    shortens notes.

2. **Classify features** into four buckets:

    | Type                     | Pattern                           | Description                                                                                                        |
    | ------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
    | **Template features**    | Has `spernakit_version` field     | Template-owned features copied from Spernakit; **READ-ONLY in derived apps**. Count is 0 in non-Spernakit projects |
    | **Base features**        | Everything else (clean slugs)     | App-specific features that describe functionality to build                                                         |
    | **Remediation features** | `remediation-*`                   | Drift fixes and template alignment corrections                                                                     |
    | **Audit findings**       | `auditSource` or runtime audit ID | Issues discovered during code audits                                                                               |

    A bare `audit-*` prefix is **not** the test: `audit-logs` is a durable capability feature, and apps carry app-owned records such as `audit-change-history`. Follow aidd's live `isAuditFinding` contract: a non-empty `auditSource` marks a finding, and `/^audit-[a-z][a-z0-9-]*-\d+-/` is the fallback for older or hand-authored records that lack the marker. A generated example is `audit-performance-1784357475-slow-queries`. Spernakit's template sync deliberately uses a narrower six-or-more-digit predicate only to keep the template's process records out of derived apps; do not use that sync filter as the general finding classifier.

    **Template features** are identified by the presence of a `spernakit_version` field in their feature.json. Check for the field; do not infer the bucket from the project's stack or name. When no feature carries it, this bucket is empty and the rest of this subsection does not apply — report `Template features: 0` and continue. These features originate from the Spernakit template and are synced to derived apps during template upgrades. In derived apps, they must NEVER be modified, renamed, deleted, or have remediations folded into them. Any fix that belongs in a template feature must be upstreamed to the Spernakit repository and applied there via the aidd-local `consolidate-features` skill.

    **In the Spernakit repository itself**, template features ARE modifiable; remediations can be folded into them and specs can be updated. **Do not bump `spernakit_version` when the spec changes.** It records the template version that _introduced_ the record — an origin marker, not a revision stamp — and every record in the corpus is maintained that way. Bumping it would make the record read as hand-edited to Spernakit's own gates and to the app-side feature-drift check, both of which compare the field exactly. Record the change in the feature's revision notes instead.

    **In Spernakit, folding is a precondition of sync, not optional housekeeping.** `bun run template:sync-features` never copies a `remediation-<date>-…` or `audit-<slug>-<digits>-…` record to a derived app — process records from the template's own development stay in the template, permanently and by design. Content reaches apps only by being folded into a durable feature, which then syncs. A completed finding left standing in Spernakit's corpus is therefore a fix that will never reach a single app, however carefully it was written. Fold it, delete the finding record, and remove its `roadmap.json` entry in the same pass (an orphan roadmap entry is a hard error in roadmap reconciliation, which blocks the whole pass).

    Base features use clean descriptive slugs (e.g., `run-console-page`, `approval-model`, `director-api-client`). They do NOT use a `feature-` prefix or date stamp. Any base-feature directory starting with `feature-` is a **poorly named** base feature that should be renamed during consolidation (see Phase 4a). This includes both dated names like `feature-20260414-director-api-client` and generic names like `feature-run-launcher`.

3. **Filter to actionable items**: Only process remediation/audit features with
   `"status": "completed"` and `"passes": true`. The current status contract has exactly
   `backlog`, `in_progress`, `waiting_approval`, `blocked`, `awaiting_acceptance`, `completed`, and
   `deferred`; `verified`, `pending`, `running`, and `failed` are
   invalid values, not compatibility aliases. Leave every non-completed or non-passing record alone
   because it represents unfinished work, and never set or clear `deferred`: it marks scope the
   owner has set aside.

    This filter applies to every phase, including creating a new owner, duplicate cleanup and
    artifact rewrites. A historical `completedAt`, implementation note or matching spec does not
    override current `status` and `passes`. Do not promote an open finding by treating it as a base
    feature. An active-run listing does not prove nobody is editing the files manually.

    **Capture each candidate's current eligibility and byte hash with the read-only guard:**

    ```text
    bun .aidd/skills/consolidate-features/scripts/check-fold-eligibility.ts --snapshot --source .aidd/features/<id>/feature.json
    ```

    Use the staged helper above; inside the aidd checkout its canonical location is
    `skills/consolidate-features/scripts/check-fold-eligibility.ts`. An unreadable or missing helper
    is a blocker, not permission to replace it with a spec-only check. Exit 0 and `eligible: true`
    permit planning that candidate; retain its `sha256` in the working plan and criterion ledger.
    Exit 1 means preserve and skip it. `--snapshot` captures discovery evidence only. Verification
    omits that flag and requires `--expect-sha256`; both flags together or neither are refused.
    The helper writes no file, including on `--dry-run`.

4. **Report discovery summary**:
    - Total features found
    - Template features count (read-only in derived apps; modifiable in Spernakit itself)
    - Base features count
    - Completed remediation features to fold (list each with ID and title)
    - Completed audit findings to fold (list each with ID and title)
    - Non-completed remediation/audit features to skip (list each)

### Phase 2: Trace Origins

For each completed remediation/audit feature, determine which base feature(s) it relates to. Use these signals:

1. **Spec content analysis**: Read the remediation feature's `spec` and `description` fields. They describe what was fixed; match this to base features that would have generated the problematic code.

2. **File path overlap**: If the remediation mentions specific files (e.g., `knip.json`, `defaults.json`, `frontend/index.html`), find base features whose specs reference those same files or the subsystem they belong to.

3. **Category matching**: Remediation features often share the same conceptual category as their source (e.g., a remediation fixing ESLint config likely maps to the ESLint/Prettier configuration feature).

4. **Dependency chains**: Check if the remediation feature lists any `dependencies`; those may point to the originating feature.

5. **Naming conventions**: Feature directory names often hint at the relationship (e.g., `remediation-20260311-build-config` relates to build/config features).

**Important**: A single remediation feature may map to multiple base features (if it fixed issues across several), and multiple remediation features may map to the same base feature. Build the full mapping before proceeding.

**A completed finding never stays standing on its own.** If a completed remediation or audit
feature cannot be mapped to any base feature, decide which of two kinds it is:

1. **It sets a lasting requirement of the product** (behavior, a contract or a check that must
   keep holding), and no feature owns that capability. Create one new feature for the capability,
   under a clean slug in the project's own vocabulary, and fold the finding into it like any other
   base feature. Do this only when the capability is real and prudent to track: a feature
   invented just to hold one finding is not.
2. **It was a one-off change to data, content or metadata** with no requirement that must keep
   holding (a corrected path, a fixed record, an edited draft, a replaced or resized image). It
   needs no feature record. Record what was done in the consolidation's `.aidd/CHANGELOG.md`
   entry (the finding's id, its fingerprint when it has one, the change and its evidence) and
   delete the record in Phase 4. Check `.aidd/findings-ledger.jsonl` for a `remediated` or
   `dismissed` event on its fingerprint first. aidd writes `remediated` when a finding completes
   through its own store, so a recurrence is detected later. A completion written by hand may have
   none: then say in the changelog entry that the fingerprint has no resolution event, so a later
   audit raises it as new. Never write the ledger yourself.

If the honest answer is neither, because deciding needs the owner, ask the owner in the report
with the record, the choice and your recommendation. Never keep a completed finding as the
default.

**Template feature protection (derived apps only)**: If a remediation maps to a feature that has `spernakit_version` and the target app is NOT `spernakit`, do NOT fold the remediation into it. Instead, flag it as "**UPSTREAM**: remediation targets template-owned feature `{id}`; fold this fix in the Spernakit repository via the aidd-local `consolidate-features` skill, then sync to derived apps via the aidd-local `spernakit-template-upgrade` skill." The remediation feature is left in place until the upstream fix lands.

### Phase 3: Fold Specifications

For each base feature that has mapped remediation/audit findings:

**Revalidate before writing.** Run the helper on each live source with
`--expect-sha256 <discovery-sha256>` immediately before any owner/spec/reference mutation. Any
changed bytes, including changed notes with completion fields still true, invalidate that plan.
Re-read and reclassify; preserve reopened or non-passing sources and their notes, and do not create
a completed owner for them. Re-read an existing target too and preserve intervening edits. These
checks are observations, not a lock: never infer exclusive ownership from them or an active-run
listing. Require exit 0, `eligible: true` and `mode: verification`; never substitute a fresh
`--snapshot` capture for that comparison or silently adopt its hash while using the old plan.

1. **Read the base feature's current `spec`** field (the numbered acceptance criteria).

    **Continue the final numbered block, not the global maximum.** Specs may contain later sections
    such as `COVERAGE AUDIT` that restart numbering at `1`. When appending criteria, inspect numbered
    lines in document order and increment the number on the **last numbered line**. Do not use the
    maximum number found anywhere in the spec: an earlier block may have a higher number and using
    it creates artificial jumps in the final block. Preserve existing numbering in every block.

2. **Analyze what the remediation fixed**: read the remediation feature's `spec` and understand the corrective action.

    **Classify every numbered criterion of the record being folded**, one by one, before writing
    anything. Each is exactly one of the following; a one-off change (Phase 2, case 2) is the
    third kind:
    - **Requirement**: something that must stay true of the product after the record is gone.
      Measured values, thresholds, named viewports, time-zone and date boundaries, counts,
      and "must not change" clauses are requirements, however specific they look.
    - **Process**: a step that only made sense while the fix was landing and binds nothing
      afterwards. Examples: "verify `bun run smoke:qc` exits 0", "re-capture every surface after
      the change", and the closing instruction that tells the coding run to amend the source
      feature. State the reason a criterion is process; when in doubt it is a requirement.
    - **One-off**: a single change to data, content or metadata that leaves no requirement behind
      (Phase 2, case 2). It is named in the changelog entry, not carried.

3. **Update the base feature's `spec`** so that every **requirement** criterion is carried into it. The goal is that if the feature were re-implemented from scratch using only the spec, the remediation issue would not recur and its acceptance could be re-run.

    **Carry the criterion, not a summary of the fix.** Keep its measured values and its
    must-not-change clauses as written: the numbers, viewports, boundaries and named cases are the
    acceptance, and a sentence describing the mechanism does not replace them. Rewording is for
    grammar and file paths only. Two criteria may share one base line only when that line states
    everything both required.

    **An earlier amendment is not the fold.** A coding run usually appended one criterion to the
    source feature when it finished the finding. That line counts for the criteria it actually
    states and no others. Compare the record's criteria against it like any other base line; do not
    treat its existence as proof the record is already folded. One pass did exactly that: it
    changed no spec text, added a note, and deleted a twelve-criterion record whose measured
    boundaries then existed nowhere in `.aidd`.

    **Correct what the fold contradicts.** If a carried criterion contradicts the base feature's
    `title`, `description` or an existing spec line (for example a title that still prescribes the
    behaviour the finding removed), correct that sentence and record the change in the fold note.

    **Examples of good spec updates:**
    - Before: `"1. Create knip.json with workspace entries for frontend and backend"`
    - After: `"1. Create knip.json with workspace entries for frontend and backend (do NOT include empty arrays like \"ignore\": [])"`

    - Before: `"3. Create defaults.json with database connection settings"`
    - After: `"3. Create defaults.json with database connection settings including ssl section: { \"enabled\": false, \"rejectUnauthorized\": true }"`

    - Before: `"2. Add theme detection script to index.html"`
    - After: `"2. Add theme detection script to index.html using explicit theme allowlist validation (var validThemes = ['ocean', 'forest', ...]; if (t && validThemes.indexOf(t) !== -1)). Do NOT use a loose truthy check like if (t && t !== 'default')"`

4. **Write the base feature's whole merged `spec` to a file under this run's `.aidd/reports/`,**
   not to the record. The Phase 4 fold writes it with `updatedAt`, the joined `affectedFiles` and
   a fold note naming the folded record and its sha256. The file replaces the owner's spec, so it
   is the owner's whole new spec: every existing criterion and paragraph, then the new criteria.
   Do not change `id`, `category`, `status`, `priority`, or other fields. Make a `title` or `description` correction
   (above) and the Spernakit template-feature revision note (Phase 1) by hand before the fold's
   check, and name each one in the report.

5. **Write the criterion ledger, which records the base criterion numbers, and check it against
   the merged spec.** For every record being folded, list each of its numbered criteria with its
   outcome: `carried → {base-feature-id} #{n}`, `process → {reason}`, or `one-off → CHANGELOG`
   for a criterion that only described a single change to data, content or metadata (the Phase 2
   rule). Then re-read the merged spec file and confirm, criterion by criterion, that the cited
   base line contains every distinctive value of the original: each number, viewport, timestamp,
   quoted string and file path. A lasting requirement with no base line, or whose values are not
   all present, is **unmapped**: carry it into an owning feature (creating one under the Phase 2
   rule when none exists), or record it as a question for the owner. Include the ledger in the
   final report.

### Phase 4: Remove Standalone Features

After successfully folding all specs:

1. **Fold every completed remediation/audit record through the records command** when its
   criteria are all `carried`, `process` or `one-off → CHANGELOG` in the Phase 3 ledger, including
   one folded into a Phase 2 feature. If the project cleans up `.aidd/reports`, first copy what the
   record still needs to `.aidd/reports/evidence/<id>/` and name that evidence in the base record's
   notes; the check below then prints a hash that includes that edit. In an aidd run use the run's
   staged bundle; outside one, `aidd records` with the same arguments:
   `bun .aidd/bin/aidd-records.js fold --project-dir . --finding <id> --into <base-id> --spec-file .aidd/reports/<merged-spec-file> --at <time>`.
   The command refuses a spec that lacks a criterion or paragraph of the old one; add what it names. Only for something you reworded, extended or dropped on purpose (Phase 3 step 3), add `--replaces <number>` with the criterion's old number, `--replaces text` for text around the criteria, or `--replaces all` for a spec without numbered criteria, and give the reason in the report. With criterion 3 reworded and 7 extended: `… --spec-file .aidd/reports/<merged-spec-file> --replaces 3 --replaces 7 --at <time>`.
   Take `<time>` from `date -u +%Y-%m-%dT%H:%M:%SZ`. First run it without `--apply`, which
   checks the finding is completed, passing and unchanged and prints a `to apply, add:` line; then
   with `--apply`, those flags and the same `--at`. The command copies the finding's exact
   bytes for as long as the apply needs them, writes the base record and removes the folder and
   roadmap mapping, all or none, and refuses any file changed since the check. If it refuses for any reason other than that spec comparison, keep the live finding and its references, stop that
   candidate, and report any provisional edits; do not overwrite another editor's changes to undo
   them or mark the fold complete. Never delete a finding's folder by hand. In a run the command
   accepts only this fold and the notes trim (Phase 5a), and only from the run that staged it.

2. **The only remediation/audit features left in place** are ones that:
    - Are not completed and passing (`status` is not `completed` or `passes` is not `true`)
    - Were flagged as UPSTREAM (target is a template-owned feature in a derived app)
    - Wait on an owner decision raised in this run's report (Phase 2), named with the question
      asked. This is a pending question, not a resting place: the next consolidation folds it once
      the owner answers

### Phase 4a: Rename Poorly Named Features

Base features should use clean descriptive slugs, NOT a leading `feature-` prefix. Scan all remaining feature directories for names matching either pattern:

- `feature-{8 digits}-{rest}` (dated feature names)
- `feature-{rest}` (generic prefixed feature names)

**Skip features with `spernakit_version`**; template-owned features must not be renamed in derived apps. Their names are controlled by the template.

For each poorly named directory:

1. **Compute the clean slug**:
    - For `feature-YYYYMMDD-slug`, strip `feature-YYYYMMDD-`. Example: `feature-20260414-director-api-client` → `director-api-client`
    - For `feature-slug`, strip `feature-`. Example: `feature-run-launcher` → `run-launcher`
2. **Check for collisions**: if a directory with the clean slug already exists, preserve both and
   report the unresolved collision
3. **Update the `id` field** inside `feature.json` to match the new directory name
4. **Update `updatedAt`** to current ISO timestamp
5. **Rename the directory** (use `mv`, not copy+delete)
6. **Update cross-references**:
    - Update all other `feature.json` files that reference the old ID in `dependencies`
    - Update project artifacts that track feature IDs, especially `.aidd/roadmap.json`, `.aidd/screen-map.md`, and any other current `.aidd/*.md` artifact that is not historical run output
    - Do not rewrite historical logs such as `.aidd/runs.jsonl`; use judgment before rewriting changelog history

**Report all renames** in the final summary:

```markdown
### Renamed Features ({count})

| Old Name                             | New Name            |
| ------------------------------------ | ------------------- |
| feature-20260414-director-api-client | director-api-client |
| feature-run-launcher                 | run-launcher        |
```

### Phase 5: Intelligent Consolidation

Beyond remediation folding, look for consolidation opportunities among base features:

1. **Duplicate detection**: Merge exact or high-confidence duplicates by preserving the union of
   requirements and references. Preserve both files when boundaries remain ambiguous and report the
   unresolved overlap; never pause the rest of the consolidation.

2. **Dependency cleanup**: Check all `dependencies` arrays. Remove references to feature IDs that no longer exist (e.g., deleted remediation features that were listed as dependencies).

3. **Orphaned references**: If any feature's `dependencies` array referenced a now-deleted remediation feature, remove that dependency entry.

4. **Artifact reference cleanup**: Search current project artifacts for deleted or renamed feature IDs. At minimum check `.aidd/roadmap.json` and `.aidd/screen-map.md`. Remove or replace references to folded remediation/audit features and renamed base features so these artifacts only point at existing feature IDs. Historical audit reports and run logs may retain old names.

5. **Citations of a deleted record**: Search the rest of the repository's tracked files for each
   deleted record's id and its `.aidd/features/{id}` path: other features' `spec` and `notes`,
   gate and test scripts, and docs. A surviving criterion that says a deleted record "must land
   first", or a script comment citing its path, now points at nothing. Rewrite each to name the
   base feature and the criterion number that carries the requirement. Report any you cannot
   change (a file outside `.aidd` that the run may not edit) instead of leaving it silently
   stale.

### Phase 5a: Notes Trim

Everywhere else, notes are append-only. Coding runs add a revision entry each time a finding closes
its loop, and this skill adds fold notes, so a record's history only grows until it buries what a
run needs. This phase is the one place notes get shorter. The records command makes the change and
copies the original first (Phase 4), but only to undo or verify the apply: the project may clean up
`.aidd/reports`, so nothing the record still needs may stay only there. The staged
helper `.aidd/skills/consolidate-features/scripts/trim-notes.ts` (in the aidd checkout: `skills/consolidate-features/scripts/trim-notes.ts`) lists and verifies. An unreadable
or missing helper is a blocker.

1. **List the records due a trim:** `bun <helper> list --features .aidd/features`. It names every
   record whose note text passes 3,000 characters, whatever its status, longest first. aidd's
   feature validation warns about the same records. Skip template-owned records in a derived app
   (Principle 9), and skip any record a run or another editor is changing now.
2. **Learn where the original will be copied.** Take `<time>` as in Phase 4, write a patch
   file `.aidd/reports/<dir>-notes.json` holding `{"notes": ["draft"]}`, and check the trim
   without `--apply`. Inside a run use the staged bundle; outside one, `aidd records`:
   `bun .aidd/bin/aidd-records.js change --project-dir . --feature <dir> --patch .aidd/reports/<dir>-notes.json --at <time>`.
   It prints `archive, named by --at: .aidd/reports/records/<folder>`, and its `to apply, add:`
   line ends `--expect features/<dir>/feature.json=<hash>`, the record's sha256 now. The original
   will be copied to `.aidd/reports/records/<folder>/files/features/<dir>/feature.json`; keep
   that path, the hash and `list`'s note characters for the ledger.

3. **Write the new `notes` array from the whole history** into the patch file. If the project cleans
   up `.aidd/reports`, copy what the record still needs to `.aidd/reports/evidence/<record>/` before
   you apply, and name that evidence in the first entry. Then apply the patch with
   `--apply`, the flags step 2 printed and the same `--at`. It replaces `notes`, and the command
   sets `updatedAt`; in a run it refuses a patch that touches any other field.
    - The first entry says what was removed: `Notes trimmed {YYYY-MM-DD}: {N} characters of history removed (original sha256 {hash}).`
      Write `(original sha256 {hash})` exactly as shown; verify looks for it. Never name the temporary copy.
    - Then the current state, meaning everything a run still needs: each decision, ruling or
      approval that still binds, with its reference; each hold and what releases it; each
      accepted limitation; each open question; and the latest revision line for every spec
      criterion a note says changed. When a later ruling superseded an earlier one, keep the later
      one and say what it replaced. A dropped ruling that still binds is the failure to avoid.
    - Leave out what only records how the record got here: progress logs, superseded plans,
      review back-and-forth, gate output and repeated revision lines.
    - Never move a requirement into or out of `spec`, and never change `spec`, `description`,
      `title`, `status`, `passes`, `priority`, `dependencies` or any other field. If the history
      shows the spec is wrong, report that to the owner instead of fixing it here.
4. **Verify each trim:** `bun <helper> verify --source .aidd/features/<dir>/feature.json --archive <archive> --expect-sha256 <hash>`.
   Only exit 0 with `reason: trimmed` passes. Every other reason (`field-changed:<name>`,
   `notes-missing-original-hash`, `notes-not-shorter`, `archive-changed`)
   means another trim at a new `--at`: correct the notes, or put the originals back and report the
   record untrimmed.
5. **Record the trim ledger:** one line per record with its id, the `before` and `after`
   characters from verify, and the original's `sha256`, plus totals for the pass. It goes
   in the report and in this run's `.aidd/CHANGELOG.md` entry, so the fleet's note size stays
   measurable.

On `--dry-run`, run step 1 only and report the list.

### Phase 5b: Roadmap Assignment (mandatory)

Phase 4a and Phase 5 already scrub deleted/renamed IDs out of `.aidd/roadmap.json`. This phase makes the **positive** assignment of every surviving and renamed feature an explicit, required check: a feature that exists on disk but has no `roadmap.features` entry is a consolidation defect, not an acceptable end state.

1. Read `.aidd/roadmap.json`. If it does not exist, **create it first**: a single `v1.0` milestone (priority 1) mapping every existing feature directory, preserving dependencies (keyed by directory). This is the shape the coding runtime auto-creates on first run — roadmap and milestones apply to every project, so a missing file is created, never skipped — then continue with the assignment below.
2. **Renamed base features** (`feature-*` → clean slug, Phase 4a): the `roadmap.features` key must have **moved** old→new verbatim (preserving `milestone` and `dependencies`). Verify the new id is present and the old id is gone.
3. **Folded-away remediation/audit features** (Phase 4): their `roadmap.features` entries must be deleted (stale-entry cleanup). Verify none remain.
4. **Every surviving feature directory** must have a `roadmap.features["{directory}"]` entry whose `milestone` exists in `roadmap.milestones`. Roadmap keys are directory names, which can differ from persisted feature IDs for template records. For any surviving feature still unmapped, assign its milestone based on its kind:
    - **Remediation/audit features** (`remediation-*` or `audit-*`): assign to the **current milestone**: the highest-priority released or active milestone. These fix existing issues and must ship in the current version, not be deferred.
    - **Base features** (clean slug): assign to the **current milestone** by default. Only use a future milestone if the feature is explicitly scoped to a future release. Never auto-create a new milestone; if no suitable milestone exists, use the current one.

    Already-mapped features are left untouched (idempotent; no churn). The owner may re-target afterward.

5. Do not shell into the aidd installation to propagate this. aidd applies the roadmap itself when the run ends — resolved dependency IDs land in the feature.json files (each feature's `priority` is its own and is left alone), and the `updated / unchanged / errors` summary is reported with the run. That covers the project this run targets; if you changed assignments in another project, report it as needing a separate pass instead of reaching outside the workspace. Nothing is propagated on a `--dry-run` pass, because nothing was written.

### Phase 6: Validation

1. **Format changed artifacts**: Run Prettier against the changed feature tree and related artifacts before validation. Typical command from the target app root:

    ```powershell
    bunx prettier --ignore-path <empty-file> --write .aidd/features .aidd/roadmap.json .aidd/screen-map.md
    ```

    The explicit `--ignore-path` override (pointed at any empty file) is required: most apps list `/.aidd/` in `.prettierignore`, so an unqualified `prettier --write` on those paths matches zero files and exits 0, formatting nothing. If one of the listed paths does not exist in the target app, omit that path rather than creating a placeholder.

2. **Validation**: Do not shell into the aidd installation to validate. aidd re-validates every feature record when the run ends and reports any contract issues with the run. That covers the project this run targets; for another project, report the metadata as unvalidated instead of reaching outside the workspace. Do not run `bun run start` from the target app root either: that resolves to the target's own `start` script (a dev server in most stacks), which will happily look like it worked.

3. **Verify results**: Read back every record you wrote and confirm it is valid JSON with the required fields, so aidd's end-of-run check has nothing left to report.

4. **If validation fails**: Fix the issues (common problems: missing required fields, invalid JSON, broken dependency references) and re-validate.

5. **Check consistency**:
    - Every folded source's archived bytes pass the helper with its discovery hash, current
      `status: completed` and `passes: true`. Record this result beside its criterion ledger.
      Comparing criteria alone cannot establish eligibility: an archived backlog finding can have
      the same spec and a stale `completedAt`. A refused source is not a completed fold, even when
      the new owner passes ordinary JSON validation
    - Every feature directory name should match its `feature.json` `id`
    - Every `dependencies` entry should point to an existing feature ID
    - Every appended criterion continues from the last numbered line in the pre-edit spec, not the
      highest number elsewhere in the document
    - Every edited `notes` value is an array that preserves all pre-existing note content; untouched
      missing/string/array shapes remain untouched. The one exception is a record trimmed in
      Phase 5a, which instead passes the helper's `verify` against the copy the apply made
    - Every deleted record has a complete Phase 3 ledger with no unmapped criterion, every
      `carried` line was confirmed against the base feature as it is on disk now, and every
      `one-off → CHANGELOG` line names its finding in this run's `.aidd/CHANGELOG.md` entry. A deleted record
      being cited by a surviving one proves only that it was mentioned, not that its requirements
      survived
    - No tracked file still cites a deleted record's id or path (Phase 5 step 5), or each remaining
      citation is listed in the report
    - No current roadmap or screen-map entry should point to a deleted folded finding or renamed old ID
    - Every surviving feature directory has a `roadmap.features["{directory}"]` entry whose `milestone` exists in `roadmap.milestones` (Phase 5b invariant; roadmap.json is always present — Phase 5b creates it when missing)
    - `git diff --check -- .aidd` should pass

6. **Report final state**:
    - Features before consolidation: N
    - Remediation/audit features folded: N
    - Features renamed (`feature-*` → clean slug): N
    - Features after consolidation: N
    - Base features updated: N (list each with ID)
    - Features created for an unowned lasting requirement: N (list each with the findings it holds)
    - One-off findings recorded in the changelog and removed: N (list each)
    - Findings left waiting on an owner decision: N (list each with the question asked); a
      completed finding is never left in place for any other reason
    - Criterion ledger for every folded record (Phase 3 step 5)
    - Notes trimmed: N, with the trim ledger and the pass's characters before and after (Phase 5a)
    - Validation: PASS/FAIL

### Phase 7: Commit

Consolidation is a source-of-truth maintenance operation. When changes were made and validation passed, commit the finished bundle before reporting completion unless the user explicitly requested `--dry-run` or explicitly said not to commit.

1. Review `git status --short` and `git diff --stat`.
2. Stage only the consolidation outputs for the target app. Include:
    - Modified base feature files
    - Deleted folded remediation/audit feature directories
    - Renamed feature directories
    - Updated `.aidd/roadmap.json`, `.aidd/screen-map.md`, or equivalent current artifacts
    - Trimmed feature files
3. Do not stage unrelated dirty files. If unrelated dirty files block a clean commit, commit only the intended paths.
    - Never stage a helper script written to perform this pass. Write such scripts outside the
      repository (the system temp directory) or delete them before committing: nothing uses them
      once the pass is done, and a committed one-shot verifier reads as maintained evidence. A
      keystrike run committed three of them (874 lines), including a note verifier that printed
      PASS after checking 5 of 15 renamed records.
    - If `.aidd/` is gitignored in this repository, the consolidation outputs are local-only and
      there is nothing to commit. Report `not committed: .aidd is gitignored` rather than
      committing anything else in their place.
4. Use a conventional commit message, typically:

    ```text
    chore(features): consolidate feature metadata
    ```

5. After commit, run `git status --short` and report any remaining unrelated dirty files.

### Phase 8: Summary

Present a concise summary:

```
Consolidation Complete: {appname}

Template features: {N} ({read-only in a derived app | source records in Spernakit}; {touched status})
Folded: {N} remediation features into {M} base features
Removed: {N} standalone remediation/audit directories
Renamed: {N} feature-* directories to clean slugs
Trimmed: {N} records' notes, {before} → {after} characters
Updated: {list of base feature IDs that were modified}
Upstream: {list of remediations targeting template features; need the aidd-local consolidate-features skill for Spernakit}
Created: {new features for unowned lasting requirements, with the findings each holds}
One-off: {findings recorded in .aidd/CHANGELOG.md and removed}
Skipped: {non-completed findings}
Awaiting owner: {completed findings left for an owner decision, with the question asked}
Validation: PASS
Commit: {commit hash or "not committed: reason"}
```

## Principles

1. **Traceability over speed**: Every completed finding must be traceable before deletion: to the base feature that now carries its requirements, to a new owning feature (Phase 2, case 1), or to the changelog entry that names a one-off change (Phase 2, case 2).
2. **Nothing stays standing, nothing is lost**: a completed finding with no base feature gets a new owning feature, a changelog entry, or a question to the owner (Phase 2). Delete it only once its criterion ledger is complete.
3. **Spec completeness**: Updated specs should be self-sufficient: a developer reading only the spec should produce correct code without needing remediation.
4. **Validation gate**: Never finish leaving a record you wrote unreadable — aidd's end-of-run feature-contract check is what reports it, and a failure there is your failure.
5. **Formatting gate**: Format changed feature artifacts before validation and before committing.
6. **Commit gate**: If consolidation changed files and the run was not `--dry-run`, commit the completed, validated bundle before final reporting unless the user explicitly opts out.
7. **No data loss**: Base feature semantics must be preserved. Only append/refine spec content, never remove existing requirements. A notes trim keeps every binding decision in the new notes (Phase 5a). The same holds for the record being folded: each lasting requirement is carried with its measured values into an owning feature (a new one under the Phase 2 rule if none exists), and each one-off change is named in the changelog, before the record is removed.
8. **Dry-run safety**: When `--dry-run` is specified, report everything but modify nothing.
9. **Template provenance**: Features with `spernakit_version` are template-owned. In derived apps, never modify, rename, delete, or fold into them. Fixes to template features must be upstreamed to the Spernakit repository. This principle is inert when no feature carries the field.
10. **Stack independence**: Never decline a consolidation because of the target's stack, framework, or lack of Spernakit provenance. The corpus is the input; if `.aidd/features/` exists, the skill runs. If it genuinely does not exist, say so plainly instead of reporting a scope restriction.

## Notes

- This skill works on one application at a time. To consolidate multiple apps, invoke it multiple times.
- If `--dry-run` is passed, run Phases 1-2 and Phase 5a step 1 only, and report the mapping and the records due a notes trim without making changes.
- Remediation features from any date should be processed, not just the current session's.
- The `updatedAt` timestamp should use the current date in ISO format (e.g., `2026-03-11T00:00:00.000Z`).
- This skill complements the aidd-local `spernakit-template-refactor` skill; run consolidation after refactoring to clean up.
