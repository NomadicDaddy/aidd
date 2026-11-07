---
name: document-changes
description: "Document any project's changes under the changelog's Unreleased section and in its feature metadata, then commit logical bundles without bumping the version, pushing or tagging. Use for change documentation and release notes; the version and date are stamped only at a release cut."
metadata:
    aidd-category: metadata
    aidd-contracts: humanize-docs, consolidate-features
    aidd-references: docs/reference/documentation-standard.md, docs/reference/feature-fields.md, docs/reference/artifacts.md
---

# Document Changes

Review everything that changed in a project since its last release, then bring every
documentation artifact into agreement with the code: the changelog's `## [Unreleased]` section and
the per-feature `feature.json` records. Documentation must be comprehensive and written in natural,
human-readable language; never raw diff or commit dumps.

This skill **documents** existing change and then commits the documentation + tracked changes in
logical bundles. It does not modify product code, and it does not push or tag.

**It never changes the version.** Fleet rule (Phillip, #38767, answered #38769): changes go under
`## [Unreleased]` with no version bump, and the version number and the dated heading are written
only at a decided release cut, by the release step (`cut-release`, or the project's own release
path such as `spernakit-bump`). A release is decided only once its milestone exists in aidd
(Steward #38781). A dated version heading with no tag behind it reads as a release that never
shipped, which is how aidd 3.7.1 and 3.8.0, Summon 1.0.1 to 1.0.4 and starsync 2.5.0 came to look
released.

## Usage

```
document-changes [app]
```

## Inputs

Resolve the target project:

1. If a path argument is given, use it.
2. Otherwise use the current working directory.

The target must be a git repository. Read, if present:

- The project's **version manifest** (see below) — authoritative; the version lives in the root manifest only. Read it; never write it here
- `VERSION`: plain-text version file (read only; the release cut changes it with the manifest)
- The project changelog (see detection order in Phase 1)
- `.aidd/features/<id>/feature.json`: existing feature records
- `docs/reference/feature-fields.md`: the feature.json field contract (read it if present; aidd has it)

### Version source

**Applies to any project, whatever its stack.** Discover the version manifest by role rather than
assuming one ecosystem. Check for these at the repository root, in order, and record which exist:

| Manifest                             | Version field                                 |
| ------------------------------------ | --------------------------------------------- |
| `package.json`                       | `version`                                     |
| `pyproject.toml`                     | `[project] version` / `[tool.poetry] version` |
| `Cargo.toml`                         | `[package] version`                           |
| `*.csproj` / `Directory.Build.props` | `<Version>`                                   |
| `*.psd1` (module manifest)           | `ModuleVersion`                               |
| `mix.exs`                            | `version:`                                    |
| `*.gemspec`                          | `spec.version`                                |
| `VERSION`                            | the whole file                                |

If several exist, the one the project's own build and release tooling reads is authoritative; the
rest follow it in lockstep. Do not add version fields to child manifests that lack them.

**A project with no version manifest is normal and fully in scope** — Go modules, static sites, docs
repos, and script collections version by git tag or by changelog header alone. In that case the
newest version header (below `[Unreleased]`) is the version of record: document the changes under
`[Unreleased]` as usual, and say in the report that the project carries no version manifest.
**Never create one**; introducing a version file is a project decision, not a documentation side
effect.

Never run `git stash`. A dirty working tree is the expected input to this skill; its changes are
part of what gets documented. Do not stash, reset, or discard anything.

## Instructions

### Phase 1 - Resolve target and detect artifacts

Read `.aidd/docs/reference/documentation-standard.md` (or the repository reference inside aidd).
Keep public product history separate from local per-change records. Existing path detection is
for discovery, not permission to migrate files or broaden the invocation.

1. Confirm the target project root, then read the version manifest identified in Inputs and `VERSION`
   (if it exists). These define the current version, which this run leaves as it is. When the
   project has neither, take the current version from the newest version tag or the changelog's
   newest version header.

2. Detect the project changelog, in this order, and record which exist:
    - `docs/CHANGELOG.md` (semver / Keep a Changelog style: `## [x.y.z] - YYYY-MM-DD`)
    - `docs/template/CHANGELOG.md` (Spernakit template)
    - `.aidd/CHANGELOG.md` (date-headed per-change style: `## [YYYY-MM-DD] - Title`)
    - `CHANGELOG.md` (root)

    A project may have **both** a semver changelog and a date-headed `.aidd/CHANGELOG.md` (aidd
    does). In that case the semver changelog is the version-bearing project changelog; the
    `.aidd/CHANGELOG.md` is the per-change log. Update whichever exist and are actively maintained
    (have recent entries), and **match each file's existing format exactly**; read the top ~40
    lines of each before writing.

3. If no public changelog exists, create `docs/CHANGELOG.md` in Keep a Changelog format, or use
   `docs/template/CHANGELOG.md` for the Spernakit template product. A local `.aidd/CHANGELOG.md`
   alone is not public history. Preserve existing active public paths unless a separately scoped
   migration updates packaging, release/history validators, tests, and links together; never
   create a duplicate public history merely to match the preferred layout.

### Phase 2 - Determine the change surface

4. Establish the "since last release" baseline:
    - The newest version tag (`git tag --list 'v*' --sort=-v:refname | head -1`), or
    - The topmost version/date header in the detected changelog if no usable tag exists.

5. Gather all changes since that baseline **and** uncommitted work:

    ```bash
    git -C <target> status --short
    git -C <target> diff --stat
    git -C <target> diff --staged --stat
    git -C <target> log --oneline --no-merges <baseline>..HEAD
    git -C <target> diff <baseline>..HEAD --stat
    ```

    Read the actual diffs for non-trivial changes; understand what each change _does_ for a user
    or operator, not just which files moved.

6. If the working tree is clean **and** there are no commits since the baseline, report "Nothing
   to document since <baseline>" and stop.

### Phase 3 - Review and classify

7. For every meaningful change, classify it:
    - **Added**: net-new feature or functionality that did not exist in the codebase before
    - **Changed**: modification to existing behavior, UX, or contracts
    - **Fixed**: bug fix
    - **Security**: security-relevant hardening or fix

8. Separate **net-new functionality** (no matching `feature.json` under `.aidd/features/`) from
   **modifications to existing features** (a matching `feature.json` exists). Match by feature
   intent and affected files, not just by name.

9. Exclude from the user-facing changelog: pure refactors with no behavior change, test-only
   changes, formatting, dependency lockfile churn, version-bump commits, and merge commits. These
   may still warrant a revision note inside a relevant `feature.json` if they materially affect a
   tracked feature.

### Phase 4 - Leave the version for the release cut

10. Do not compute or write a new version. The manifest, `VERSION`, the changelog's version
    headings and every `shippedVersion` stay exactly as they are. Note in the summary which bump the
    `[Unreleased]` content would call for at the next cut, as advice for whoever decides it:
    - **Minor** (`+0.1.0`) if any net-new user-facing feature or functionality was added.
    - **Patch** (`+0.0.1`) if changes are only fixes, internal changes, or non-feature
      modifications.
    - Never a new major unless the invocation asks for one. For pre-1.0 apps, never `1.0.0`.

11. The release step owns the version: it decides it against a milestone defined in aidd, renames
    `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`, writes the manifest and `VERSION`, and stamps
    `shippedVersion` on the records this release completes (see `cut-release`'s release stamp, or
    the project's own release path such as `spernakit-bump`).

### Phase 5 - Draft feature.json create/update

Follow the field contract in `docs/reference/feature-fields.md` if present; otherwise use the standard
contract: required `id`, `title`, `description`, `category`, `dependencies`, `status`, `passes`;
common optional `priority`, `spec`, `affectedFiles`, `summary`, `notes`, `createdAt`,
`updatedAt`, `completedAt`.

12. **Net-new functionality without a feature.json**: create
    `.aidd/features/<clean-slug>/feature.json`:
    - `id` is a clean descriptive kebab slug (e.g. `run-console-page`), NOT `feature-YYYYMMDD-…`.
      The directory name must equal `id`. Honor the accepted ID shapes in `feature-fields.md`.
    - **Add the feature to `.aidd/roadmap.json` in the same edit** (create the roadmap — a single
      `v1.0` milestone at priority 1 mapping every feature — if it is somehow absent; roadmap and
      milestones apply to every project). The validator rejects a feature with no milestone, so a new
      record that only exists under `.aidd/features/` fails aidd's feature-contract check. Give it the milestone
      its nearest sibling uses (the feature it depends on, or the one it extends) rather than
      inventing one.
    - `title` / `description`: clear human prose describing the behavior delivered.
    - `spec`: acceptance criteria, phrased as verifiable statements ("1. Verify …\n2. Verify …"),
      matching the style of existing aidd feature files in the project.
    - `category`, `dependencies` (present even if `[]`), `affectedFiles` from the diff.
    - `status: "completed"` and `passes: true` only if the work is actually shipped and verified;
      otherwise `status: "in_progress"` / `passes: false`. Never set `passes: true` with
      `status: "backlog"`.
    - `createdAt` / `updatedAt`: current ISO timestamp.
    - `completedAt`: the same current ISO timestamp when the new record is completed; omit it while
      the feature remains open.
    - Add a revision note (see step 14).

13. **Modified existing feature**: update its `feature.json` in place:
    - Refresh `description`/`spec` only if the behavior contract genuinely changed; keep prose
      natural.
    - When appending numbered `spec` criteria, continue from the number on the last numbered line in
      document order. Existing later blocks may restart at `1`; never use the global maximum.
    - Set or refresh `summary` with a concise human description of the current state.
    - Refresh `affectedFiles` to reflect this revision's diff: union the existing paths with the
      files this run touched (project-root-relative), dropping any that no longer exist. Never
      leave it empty when the feature is `completed` / `passes: true`.
    - Update `updatedAt` to the current ISO timestamp.
    - Set `completedAt` to the current ISO timestamp only when this revision moves the feature into
      `completed`. Preserve an existing completion timestamp for an already-completed feature, and
      remove it when reopening the feature.
    - Leave template-owned `spernakit_version` untouched. Do not rename IDs or directories.

    Any feature reaching `status: "completed"` / `passes: true` in this run, whether newly
    created (step 12), modified here, or flipped from `backlog` / `in_progress` to completed, must
    carry a non-empty `affectedFiles` derived from the diff. aidd's feature-contract check emits a
    (non-blocking) warning for completed features missing it.

14. **Revision detail** (both create and update): normalize `notes` at the write boundary —
    missing/null to `[]`, a string to `[existingString]`, an array to a copy — then append the
    structured entry and persist the result as an array. Preserve every existing string:

    ```
    "notes": [
      …existing notes…,
      "Revision Unreleased (<YYYY-MM-DD>): <specific, concrete description of what changed in this revision>."
    ]
    ```

    Leave `shippedVersion` as it is. It records the version this feature's current state shipped
    in, and nothing ships until the release cut, which rewrites this run's `Revision Unreleased`
    notes to the version it decides and stamps `shippedVersion` then. Revision detail must be
    specific (what behavior/area changed), not a generic "updated".

    **Trim notes that have grown too long.** Notes only ever grow, and this step is where they grow
    before each push. After appending, list the project's records whose notes pass 3,000
    characters with `bun .aidd/skills/consolidate-features/scripts/trim-notes.ts list --features .aidd/features`
    (inside the aidd checkout: `skills/consolidate-features/scripts/trim-notes.ts`). If the list
    names a record this run wrote to, trim that record with `consolidate-features` Phase 5a (notes
    only, exact original archived first) before the commit phase. List the other records in the
    summary as due a trim; they don't hold up this pass. aidd's feature validation warns about the
    same records.

    **Milestone follows shipped version** (applied by the release cut, when it stamps
    `shippedVersion`; this run leaves the mapping as it is): after stamping `shippedVersion` on a
    completed feature, check its entry in `.aidd/roadmap.json` (`features.<dir>.milestone`). A completed
    feature belongs in the milestone whose `v<major>.<minor>`-named bound is the greatest one at
    or below the shipped version (the last such milestone is open-ended upward). Only pull the
    feature BACK: if its current milestone sits ahead of that target in priority order, rewrite
    `features.<dir>.milestone` and leave the feature's own `priority` as it is. Never move a feature forward out of an earlier milestone (`shippedVersion`
    records the latest revision, not original delivery — an MVP feature revised in 1.4 stays in
    MVP), and leave the mapping untouched when no milestone name parses as `v<major>.<minor>`.
    The web panel's Milestones tab "Auto-place features" repair applies the same rule as a
    safety net for anything missed here.

### Phase 6 - Draft the changelog entry

All prose written in this phase (and any refreshed `description`/`summary`/`spec` prose in Phase 5)
follows the humanize-docs style contract (`.aidd/skills/humanize-docs/SKILL.md`, staged into this workspace; or `<aidd-root>/skills/humanize-docs/SKILL.md` in the aidd repo);
read it before drafting. Minimum bar if it is unavailable: plain natural language, no em-dashes,
no AI filler (delve, leverage, robust, seamless, comprehensive), and describe what changed for the
user rather than praising the change.

15. Write the entry in the **detected file's existing format**:

    **Semver / Keep a Changelog** (`docs/CHANGELOG.md`, `docs/template/CHANGELOG.md`): write the
    entries under one `## [Unreleased]` section at the top, above the newest version. If it already
    exists, add to its subsections and keep what is there; otherwise create it. Never write a
    version number or a date into this heading, and never add a new `## [X.Y.Z] - <date>` section:
    only the release cut turns `[Unreleased]` into a version.

    ```markdown
    ## [Unreleased]

    ### Added

    - <one line per item: WHAT changed for the user, not HOW; group related items>

    ### Changed

    - …

    ### Fixed

    - …

    ### Security

    - …
    ```

    Omit empty sections. One line per entry, natural language, parenthetical for technical
    context. Never paste raw `feature.json` text or commit subjects.

    **Date-headed** (`.aidd/CHANGELOG.md`): match the existing structure, typically:

    ```markdown
    ## [<YYYY-MM-DD>] - <Concise Title>

    ### Added / Changed / Fixed

    - <human description; reference feature IDs the way existing entries do>

    ### Verification

    - <how the change was verified, mirroring existing entries' verification notes>
    ```

16. If both a semver and a date-headed changelog are active, put the grouped notes under the semver
    changelog's `[Unreleased]`, and a per-change dated entry in `.aidd/CHANGELOG.md`, consistent with
    how the project already uses each. The date-headed log records when a change was made, not a
    release, so its dated headings are unaffected by this rule.

### Phase 7 - Apply

17. Write:
    - Changelog file(s)
    - All `feature.json` create/update operations

    Nothing else: not the version manifest, not `VERSION`.

18. Normalize and validate (best effort, non-fatal; report failures, do not auto-"fix" code):
    - If a formatter exists, run it on touched files (e.g. `bun run format`, `ruff format`, `cargo fmt`).
    - Do not shell into the aidd installation to validate feature files. aidd re-validates every
      record when the run ends and reports any contract issues with the run; read back what you
      wrote instead, and report a record you could not make valid.
    - Verify the version is untouched: the manifest and `VERSION` (if present) read as they did at
      Phase 1, and no version heading changed. Where this run wrote to a semver changelog, its top
      section is `## [Unreleased]`. A project with only a date-headed changelog has no
      `[Unreleased]` section, and this check does not ask for one.

19. Leave the working tree ready for the commit phase. Do **not** tag or push at any point.

### Phase 8 - Commit

20. Group the uncommitted changes into coherent bundles. Typical groups for a documentation run:
    - **docs**: the changelog file(s), with no version manifest or `VERSION` change.
    - **features**: `.aidd/features/**/feature.json` create/update batch (one bundle, or split
      per major feature area if the set is large and naturally separable).
    - **code**: any product code changes the user already had in the dirty tree. Group these by
      concern the same way `commit-bundles` would; do not lump unrelated work into one commit.

    **A project that ignores `.aidd/` has no features bundle, and that is correct.** A repository
    with its own push remote hides `.aidd/` wholesale (aidd and Spernakit both do), so the feature
    records and `.aidd/CHANGELOG.md` are written and never staged. Write them anyway because they are
    the project's own metadata, and expect the tracked changelog to carry the release notes alone. Do
    not "fix" this by force-adding them.

    If the project's formatter was not already run in Phase 7 (step 18), run it now before staging.

    For each bundle, stage only that bundle's files, write a commit message in the project's
    existing style (read recent `git log --oneline -20` first), and commit. Do not use
    `git add -A` across bundles. Never run `git stash`. Never push, force-push, tag, or amend
    a published commit. Never pass `--no-verify`.

    **Stage the bundle, then commit with no path arguments.** `git commit <paths>` re-reads those
    paths from the working tree and discards whatever is staged for them, including a
    `git update-index --chmod=+x`. Under `core.fileMode=false` (Windows) that silently records an
    executable hook as `100644`, which POSIX git then refuses to run. It also cannot express an
    index-only removal: `git rm --cached` leaves the file on disk, so a path-scoped commit records
    it as present again.

    If a pre-commit hook fails, fix the underlying issue and create a NEW commit; do not
    `--amend` the failed attempt.

### Phase 9 - Summary

21. Report:
    - Version: unchanged at `<current>`, and the bump the `[Unreleased]` content would call for at
      the next cut (minor or patch, and why)
    - Changelog file(s) updated under `[Unreleased]`
    - feature.json: N created, M updated (list IDs)
    - Notes trimmed this pass (with characters before and after), and other records due a trim
    - All files written
    - Commits created: N (list short SHA + subject for each)
    - Any anomalies (ambiguous feature matches, unclassifiable changes, validator warnings)

## Anti-Patterns to Avoid

| Anti-Pattern                                   | Correct Approach                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| Pasting commit subjects / diffs into changelog | Rewrite as concise, user-facing natural language                      |
| `feature-YYYYMMDD-slug` IDs for new base work  | Clean descriptive slug; directory name equals `id`                    |
| Bumping any version, or dating a heading       | `## [Unreleased]` only; the release cut stamps version and date       |
| Creating a manifest for a project without one  | Version by git tag / changelog header; never introduce a version file |
| Advising `1.0.0` / a new major unprompted      | Advise within the current major                                       |
| `git stash` to "clean" the tree                | The dirty tree is the input; never stash, reset, or discard           |
| Generic "updated" revision notes               | Specific: what behavior/area changed in this revision                 |
| New `feature.json` with no roadmap entry       | Add it to `.aidd/roadmap.json` too (create the roadmap if absent)     |
| `git commit <paths>` for a staged bundle       | Stage the bundle, then `git commit` with no paths                     |
| Tagging or pushing from this skill             | Commit bundles only; tagging and pushing remain the user's call       |
| Inventing a new changelog format               | Match the detected file's existing format exactly                     |
| Documenting refactors/tests as user features   | Exclude from changelog; note in feature.json only if material         |

## Notes

- Comprehensive **and** natural: every artifact should read as if a careful human wrote it for
  the next reader, not as machine output.
- Net-new = did not exist in the codebase before. Such functionality must get a `feature.json`,
  not just a changelog line.
- The version is the project's own semver in its root version manifest (+ `VERSION`). This skill
  reads it and never writes it; the release cut writes it, names the changelog section after it,
  and stamps it per feature as `shippedVersion`.
- If feature/diff matching is ambiguous, preserve existing metadata and report the unresolved match.
