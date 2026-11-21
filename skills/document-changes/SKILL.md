---
name: document-changes
description: "Document any project's changes in its changelog and feature metadata, stamp the version its current aidd milestone calls for when the merge changes shipped behaviour, then commit logical bundles without pushing or tagging. Use for change documentation and release notes."
metadata:
    aidd-category: metadata
    aidd-contracts: humanize-docs, consolidate-features
    aidd-references: docs/reference/documentation-standard.md, docs/reference/feature-fields.md, docs/reference/artifacts.md
---

# Document Changes

Review everything that changed in a project since its last version, then bring every
documentation artifact into agreement with the code: the changelog and the per-feature
`feature.json` records. Documentation must be comprehensive and written in natural,
human-readable language; never raw diff or commit dumps.

This skill **documents** existing change and then commits the documentation + tracked changes in
logical bundles. It does not modify product code, and it does not push or tag.

**The version follows the project's current aidd milestone** (fleet rule R5, Phillip #60558 and
Yes #60560): a new app starts at `0.1.0`, and MVP is the 0.x line. Milestone `vX.Y`'s first merge to
main that changes shipped behaviour takes `X.Y.0`, and each later one, fixes included, takes the
next patch, each with its dated changelog heading. One feature is one reviewed merge, so a feature
too big for one is split into separate records before it is built. A rare patch milestone `vX.Y.Z`
stamps once, when its last feature lands. Versions already stamped stand, so a milestone opened
under the old rule (first merge `X.Y.1`) keeps its numbering. A merge that changes no shipped
behaviour (docs, tests, records only) stays under `## [Unreleased]`. Pushing, tagging and publishing
happen only inside a release Yes (R9), so a dated heading here is a version on main, not a published
release. Phase 4 says how to work out the number.

## Usage

```
document-changes [app]
```

## Inputs

Resolve the target project:

1. If a path argument is given, use it.
2. Otherwise use the current working directory.

The target must be a git repository. Read, if present:

- The project's **version manifest** (see below) — authoritative; the version lives in the root manifest only. Phase 4 writes it when it stamps a version
- `VERSION`: plain-text version file, written in lockstep with the manifest when one exists
- `.aidd/roadmap.json`: the milestones, which set the version (Phase 4)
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
newest version header (below `[Unreleased]`) is the version of record: a stamp in Phase 4 writes
only the changelog heading, and the report says the project carries no version manifest.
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
   (if it exists). These define the current version. When the project has neither, take the
   current version from the changelog's newest version header, or the newest version tag if it has
   none. Also find the README's current-version line, if the root README has one (step 13 defines
   it), and record its version.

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

4. Establish the "since last version" baseline:
    - The commit that wrote the changelog's topmost version heading
      (`git log -1 --format=%H -S '## [<version>]' -- <changelog>`), since versions now reach main
      untagged, or
    - The newest version tag (`git tag --list 'v*' --sort=-v:refname | head -1`) when the changelog
      has no version heading.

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

### Phase 4 - Stamp the version the milestone calls for

10. **Choose the target heading** for this run's entries. Phases 6 and 7 write to it and check
    it, so pick it once, here, and name it in the summary. **First apply step 12's open-patch
    check: when a patch milestone was open before this merge, it governs every case below**, the
    branch's own heading included, and only that milestone's finishing merge writes a version
    heading, which is exactly its reserved version. The target is
    exactly one of:
    - **The branch's version heading.** This branch already carries a version that main does not
      (an earlier run stamped it, and the branch has not merged yet). Reuse it: this run's entries
      go under that heading, and nothing is bumped again. One version per merge.
      **Not when a patch milestone `vA.B.Z` was open before this merge** (step 12). A branch stamped
      before it opened never keeps its separate version. While members remain after this merge,
      the stamp is withdrawn: its entries go back under `## [Unreleased]` with the `(vA.B.Z)`
      marker, the manifest, `VERSION` and README line return to main's version, and its records'
      `shippedVersion` returns to what main has, each with a `Revision Unreleased` note. When this
      merge finishes the milestone, the branch's heading becomes exactly `## [A.B.Z]` instead, and
      the finishing merge consolidates under it (step 13); the version files take `A.B.Z`.
    - **A new version heading**, from steps 11 and 12, unless a patch milestone is open (step 12
      checks that first). This needs the changes to reach main in one
      merge with at least one that changes shipped behaviour: any Added, Changed, Fixed or Security
      entry from Phase 3.
    - **`## [Unreleased]`** in every other case. That means docs, tests, records, formatting or
      refactors with no behaviour change, a branch that will not merge as it stands because more
      work is to follow, any shipped merge while a patch milestone is open, whatever milestone its
      records are in (step 12; Phillip Yes #60672), or a version that does not map to its milestone.

11. **Find the milestone this merge delivers** in `.aidd/roadmap.json`: the milestone that
    `features.<id>.milestone` names for the records this merge completes or revises. Do not use the
    first unfinished milestone. That is a progress summary, and on the merge that completes a
    milestone's last record it already names the next milestone, which Phillip may not have
    approved yet (R24). A milestone starts only when a merge delivers one of its records, and
    coding reaches those only after its approval.
    - No `.aidd/roadmap.json`: create it first, with one milestone at priority 1 mapping every
      feature. That milestone is `MVP` when the project has no version or one below 1.0.0, since
      a new app starts at 0.1.0 on the 0.x line (R5). Otherwise it is `vA.B`, after the current
      version. Then read it as below.
    - One milestone across those records: that is the one.
    - Records in more than one milestone: the one whose `vX.Y` matches the current version's
      `A.B`, if there is one. Otherwise there is no clean mapping (step 12).
    - No record touched, as with a fix outside any tracked feature: the milestone whose `vX.Y`
      matches `A.B`, since the merge continues it. Otherwise there is no clean mapping.

    Step 12 checks for an open patch milestone before it uses the milestone found here.

    Its name gives `X.Y` when it reads as `vX.Y` (`v0.10`, `v3.9`) or as `vX.Y.0`, which is the
    same line written long (`v1.2.0`). A name `vX.Y.Z` with `Z` above 0 is a patch milestone
    (`v1.2.1`; step 12). `MVP` is the 0.x line: it gives `X` = 0 and `Y` = the current minor, or 1
    when the project has no version yet.

    **One feature, one merge.** When the merge completes more than one record, or adds new scope to
    a record an earlier merge already completed, the feature was not split. Stamp as usual and
    report it for the lead, so later records get split before they are built. A fix to a completed
    record is not new scope: under R5 a fix takes its own patch, so it is never reported here.

12. **Work out the version** from the current one, `A.B.C`. Check the open-patch-milestone bullet
    first: when it applies, it decides the target, whatever the other bullets say.
    - No version yet (no manifest version, `VERSION` or dated heading): this is a new app, and its
      first behaviour-changing merge takes `0.1.0`.
    - `A.B` below `X.Y`: this merge starts the milestone, and takes `X.Y.0` as its own dated
      heading (R5, #60558).
    - `A.B` equal to `X.Y`: the next patch, `A.B.(C+1)`. This holds for a milestone opened under
      the old rule too: one that started at `X.Y.1` continues from its current number, and no
      `X.Y.0` heading is written for it afterwards.
    - `A.B` above `X.Y`: the merge revises a record of an earlier milestone, such as a fix to a
      v1.5 feature while the app is at 1.6.x. The version continues where it is, with the next
      patch `A.B.(C+1)`; an earlier milestone never pulls the version back.
    - A patch milestone `vX.Y.Z` groups several features into one release bump, so it stamps once
      (R5, Phillip #60620 and #60625). Its **member set** is every record mapped to it whose status
      is not `deferred`: a deferred record does not hold a milestone open (R24), and a record moved
      to a later milestone is no longer mapped to it. A merge after which some member is still
      unfinished targets `## [Unreleased]`, even when it changes shipped behaviour, and each of its
      entries ends with the marker `(vX.Y.Z)` so the finishing merge can find it. The merge after
      which every member is completed is the finishing merge, and takes exactly `X.Y.Z` (step 13).
      When `X.Y.Z` is not above the current version, it does not map cleanly (next bullet).
    - **While a patch milestone is open, every shipped merge waits for it** (R5, Phillip Yes
      #60672). A patch milestone `vA.B.Z` is open for a merge when the current version is
      `A.B.C` with `C` below `Z` and some member is still unfinished after this merge. The merge
      that leaves no member unfinished is the finishing merge, not one made while it is open.
      Every merge that changes shipped behaviour in that time, fixes and records of other milestones
      included, targets `## [Unreleased]` with the `(vA.B.Z)` marker, and the records it completes
      or revises join the stamp. It does not finish the milestone; only its members do. The
      finishing merge stamps `A.B.Z` on them as on members.
    - Any other milestone name, or no clean mapping from step 11: the version and milestone do not
      map cleanly. The target is
      `## [Unreleased]`; report the mismatch for the app's lead to settle with Steward. Never invent
      a milestone or renumber one to make it fit.

    **Walkthrough: a patch milestone.** The app is at 1.2.4. Milestone `v1.2.5` holds `fix-a`,
    `fix-b` and `idea-c`, and `idea-c` is deferred, so the member set is `fix-a` and `fix-b`. The
    merge that completes `fix-a` targets `[Unreleased]`: its Fixed entry ends `(v1.2.5)`, and
    `fix-a` gets `Revision Unreleased` with no `shippedVersion`. A docs-only merge in between adds
    an unmarked entry, which stays under `[Unreleased]`. Then an unrelated fix to `old-record`
    (milestone v1.1) merges: v1.2.5 is open, so its entry is marked `(v1.2.5)` too, and it does not
    take 1.2.5 on its own. The merge that completes `fix-b` is the finishing merge. A new
    `## [1.2.5]` heading takes `fix-b`'s entries and every `(v1.2.5)` entry moved out of
    `[Unreleased]`, with the markers removed. The docs entry stays under `[Unreleased]`. `fix-a`,
    `fix-b` and `old-record` take `shippedVersion` 1.2.5, and `idea-c` is untouched.

13. **Write it** (Phase 7 applies it). For a new version heading: the version manifest and `VERSION`
    (when present) take the new version, and so does a README line stating the current version
    (such as `This is version X.Y.Z`), where the root README carries one, and the semver changelog's
    `## [Unreleased]` becomes `## [X.Y.Z] - YYYY-MM-DD` (today's local date). For the branch's
    version heading: the manifest and `VERSION` already hold it and stay as they are, and the
    heading keeps its version and date. That README line is corrected to the heading's version
    only where it differs, as when an earlier run stamped the branch before this rule.
    In both cases a fresh `## [Unreleased]` stays above the version only if entries remain that it
    does not include. Each record this merge completes or revises takes the version as
    `shippedVersion` (step 16).

    **A patch milestone's finishing merge** writes a new `## [X.Y.Z] - YYYY-MM-DD` heading. It holds
    this merge's entries plus every `[Unreleased]` entry marked `(vX.Y.Z)`, moved out with the
    marker removed. Unmarked `[Unreleased]` entries stay where they are. Every completed member of
    the milestone, and every record a marked merge completed or revised, takes `X.Y.Z` as
    `shippedVersion`, not only this merge's records (step 16).

    Never tag or push: the push, tag, GitHub Release and publication
    happen only when the lead carries out a release Yes (R9, `cut-release`).

    **The README's current-version line** is a line of the root README that states this project's
    own version: in the form `This is version X.Y.Z`, or the project's manifest name beside the
    version Phase 1 read. A line giving any other version, such as a required Bun or Node version
    or a dependency's, is never it. Find it in Phase 1. With none, write nothing to the README;
    with more than one, stop and ask which, and write none of them until answered.

### Phase 5 - Draft feature.json create/update

Follow the field contract in `docs/reference/feature-fields.md` if present; otherwise use the standard
contract: required `id`, `title`, `description`, `category`, `dependencies`, `status`, `passes`;
common optional `priority`, `spec`, `affectedFiles`, `summary`, `notes`, `createdAt`,
`updatedAt`, `completedAt`.

14. **Net-new functionality without a feature.json**: create
    `.aidd/features/<clean-slug>/feature.json`:
    - `id` is a clean descriptive kebab slug (e.g. `run-console-page`), NOT `feature-YYYYMMDD-…`.
      The directory name must equal `id`. Honor the accepted ID shapes in `feature-fields.md`.
    - **Add the feature to `.aidd/roadmap.json` in the same edit** (create the roadmap if it is
      somehow absent, as step 11 says; roadmap and milestones apply to every project). The validator rejects a feature with no milestone, so a new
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
    - Add a revision note (see step 16).

15. **Modified existing feature**: update its `feature.json` in place:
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
    created (step 14), modified here, or flipped from `backlog` / `in_progress` to completed, must
    carry a non-empty `affectedFiles` derived from the diff. aidd's feature-contract check emits a
    (non-blocking) warning for completed features missing it.

16. **Revision detail** (both create and update): normalize `notes` at the write boundary —
    missing/null to `[]`, a string to `[existingString]`, an array to a copy — then append the
    structured entry and persist the result as an array. Preserve every existing string:

    ```
    "notes": [
      …existing notes…,
      "Revision <X.Y.Z or Unreleased> (<YYYY-MM-DD>): <specific, concrete description of what changed in this revision>."
    ]
    ```

    Name the target heading's version from Phase 4 (new, or the branch's reused one), and set
    `shippedVersion` to it on each record this merge completes or revises. When the target is
    `## [Unreleased]`, write `Revision Unreleased` and leave `shippedVersion` as it is; the next
    stamping merge names the version. A patch milestone's finishing merge also sets
    `shippedVersion` to `X.Y.Z` on each earlier member, or record a marked merge revised, whose
    last revision is `Revision Unreleased`, and appends this note to it:
    `Revision X.Y.Z (<YYYY-MM-DD>): released in patch milestone vX.Y.Z.` The earlier note stays as
    written. Revision detail must be
    specific (what behavior/area changed), not a generic "updated".

    **Trim notes that have grown too long.** Notes only ever grow, and this step is where they grow
    before each push. After appending, list the project's records whose notes pass 3,000
    characters with `bun .aidd/skills/consolidate-features/scripts/trim-notes.ts list --features .aidd/features`
    (inside the aidd checkout: `skills/consolidate-features/scripts/trim-notes.ts`). If the list
    names a record this run wrote to, trim that record with `consolidate-features` Phase 5a (notes
    only, exact original archived first) before the commit phase. List the other records in the
    summary as due a trim; they don't hold up this pass. aidd's feature validation warns about the
    same records.

    **Milestone follows shipped version**, whenever this run stamps `shippedVersion` on a
    completed feature: check its entry in `.aidd/roadmap.json` (`features.<dir>.milestone`). A completed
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

17. Write the entry in the **detected file's existing format**:

    **Semver / Keep a Changelog** (`docs/CHANGELOG.md`, `docs/template/CHANGELOG.md`): write the
    entries under the target heading Phase 4 chose, adding to its subsections and keeping what is
    there:
    - **The branch's version heading:** add to it where it stands. Do not create or move an
      `## [Unreleased]` section for these entries.
    - **A new version heading:** gather the entries under `## [Unreleased]` at the top, then rename
      that section `## [X.Y.Z] - YYYY-MM-DD`, so it carries every entry the merge ships. While a
      patch milestone is unfinished, its `(vX.Y.Z)` entries are not this merge's: leave them, and
      any other entry that does not belong to this version, under a fresh `## [Unreleased]`.
    - **A patch milestone's finishing merge:** a new `## [X.Y.Z] - YYYY-MM-DD` below
      `## [Unreleased]`, holding this merge's entries and the `(vX.Y.Z)` entries moved out of
      `[Unreleased]`, markers removed (step 13). Remove `[Unreleased]` only if nothing is left in it.
    - **`## [Unreleased]`:** add to that section at the top, above the newest version, creating it
      if it is missing. A patch-milestone merge marks each entry `(vX.Y.Z)` (step 12).

    Write no other version heading.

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

18. If both a semver and a date-headed changelog are active, put the grouped notes under the semver
    changelog's target heading from Phase 4, and a per-change
    dated entry in `.aidd/CHANGELOG.md`, consistent with how the project already uses each. The
    date-headed log records when a change was made, so its dated headings are not version headings.

### Phase 7 - Apply

19. Write:
    - Changelog file(s)
    - All `feature.json` create/update operations
    - When the target is a new version heading: the version manifest, `VERSION` and the README's
      current-version line (each when present), and nothing else of the project's. A reused branch
      heading writes only that README line, and only where it differs from the heading's version.
      `## [Unreleased]` writes none of them

20. Normalize and validate (best effort, non-fatal; report failures, do not auto-"fix" code):
    - If a formatter exists, run it on touched files (e.g. `bun run format`, `ruff format`, `cargo fmt`).
    - Do not shell into the aidd installation to validate feature files. aidd re-validates every
      record when the run ends and reports any contract issues with the run; read back what you
      wrote instead, and report a record you could not make valid.
    - Verify the target heading:
        - **New version heading:** the manifest, `VERSION`, the README's current-version line (when
          present) and the changelog's topmost version heading all read the same `X.Y.Z`, and no
          older heading changed. For a patch milestone's finishing merge, no `(vX.Y.Z)` marker is
          left, and every completed member and marked merge's record has `shippedVersion` `X.Y.Z`.
        - **Branch's version heading:** the manifest and `VERSION` read as they did at Phase 1, they
          and the README's current-version line (when present) equal that heading's version, and
          this run's entries sit under it.
        - **`## [Unreleased]`:** the manifest and `VERSION` read as they did at Phase 1, and the semver
          changelog this run wrote to has `## [Unreleased]` at the top.

        A project with only a date-headed changelog has no version or `[Unreleased]` heading, and
        this check does not ask for one.

21. Leave the working tree ready for the commit phase. Do **not** tag or push at any point.

### Phase 8 - Commit

22. Group the uncommitted changes into coherent bundles. Typical groups for a documentation run:
    - **docs**: the changelog file(s), with the version manifest, `VERSION` and the README's
      current-version line when this run wrote them, so the number, its heading and that line land
      in one commit.
    - **features**: `.aidd/features/**/feature.json` create/update batch (one bundle, or split
      per major feature area if the set is large and naturally separable).
    - **code**: any product code changes the user already had in the dirty tree. Group these by
      concern the same way `commit-bundles` would; do not lump unrelated work into one commit.

    **A project that ignores `.aidd/` has no features bundle, and that is correct.** A repository
    with its own push remote hides `.aidd/` wholesale (aidd and Spernakit both do), so the feature
    records and `.aidd/CHANGELOG.md` are written and never staged. Write them anyway because they are
    the project's own metadata, and expect the tracked changelog to carry the release notes alone. Do
    not "fix" this by force-adding them.

    If the project's formatter was not already run in Phase 7 (step 20), run it now before staging.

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

23. Report:
    - Target heading: a new version (`<old>` to `<new>`, and the milestone this merge delivers),
      the branch's version reused (`<version>`, nothing bumped), or `## [Unreleased]` with the
      reason (no shipped behaviour, the branch merges later, or the version and milestone do not
      map cleanly, naming both)
    - Changelog file(s) updated
    - feature.json: N created, M updated (list IDs)
    - Notes trimmed this pass (with characters before and after), and other records due a trim
    - All files written
    - Commits created: N (list short SHA + subject for each)
    - Any anomalies (ambiguous feature matches, unclassifiable changes, validator warnings)

## Anti-Patterns to Avoid

| Anti-Pattern                                   | Correct Approach                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| Pasting commit subjects / diffs into changelog | Rewrite as concise, user-facing natural language                        |
| `feature-YYYYMMDD-slug` IDs for new base work  | Clean descriptive slug; directory name equals `id`                      |
| Choosing a version by the size of the change   | The milestone sets it: first merge `X.Y.0`, then `+1` per merge         |
| Stamping a merge that ships no behaviour       | Docs, tests and records stay under `## [Unreleased]`                    |
| Bumping twice before one merge                 | One version per merge; later runs add to that heading                   |
| Forcing a version that does not fit            | Stamp nothing and report the mismatch to the lead and Steward           |
| Creating a manifest for a project without one  | Version by changelog header / git tag; never introduce a version file   |
| `git stash` to "clean" the tree                | The dirty tree is the input; never stash, reset, or discard             |
| Generic "updated" revision notes               | Specific: what behavior/area changed in this revision                   |
| New `feature.json` with no roadmap entry       | Add it to `.aidd/roadmap.json` too (create the roadmap if absent)       |
| `git commit <paths>` for a staged bundle       | Stage the bundle, then `git commit` with no paths                       |
| Tagging or pushing from this skill             | Commit bundles only; push and tag happen only inside a release Yes (R9) |
| Inventing a new changelog format               | Match the detected file's existing format exactly                       |
| Documenting refactors/tests as user features   | Exclude from changelog; note in feature.json only if material           |

## Notes

- Comprehensive **and** natural: every artifact should read as if a careful human wrote it for
  the next reader, not as machine output.
- Net-new = did not exist in the codebase before. Such functionality must get a `feature.json`,
  not just a changelog line.
- The version is the project's own semver in its root version manifest (+ `VERSION`). The current
  aidd milestone sets it; this skill writes it at each merge that ships behaviour, names the
  changelog section after it, and stamps it per feature as `shippedVersion`.
- If feature/diff matching is ambiguous, preserve existing metadata and report the unresolved match.
