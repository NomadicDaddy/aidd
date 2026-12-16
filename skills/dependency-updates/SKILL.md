---
name: dependency-updates
description: "Review a project's available dependency updates and audit findings, and with --apply take the patch and minor updates its pin policy allows, run its own checks, and commit them as a dedicated chore(deps) commit. Use to review or apply dependency updates; it does not replace the dependencies skill."
metadata:
    aidd-category: metadata
---

# Dependency Updates

Review the dependency updates a project can take, and optionally take them. The script reads the
project's own manifests, lockfile, `bun outdated` and audit, and decides every target by fixed
rules, so the result is the same whoever runs it. It never downgrades a package, never touches a
held one, and never relaxes or bypasses a check. Documenting why each dependency is there is the
`dependencies` skill's job, not this one's.

## Usage

```
dependency-updates [app] [--apply] [--include-major] [--skip <pkg>]...
```

- `app`: a project path, or a registered project's name under the configured
  `applicationsRoot`. Defaults to the current directory.
- `--apply`: take the proposed updates. Without it the run is a dry run that changes no manifest
  or lockfile.
- `--include-major`: take major updates too. Without it they are listed and skipped.
- `--skip <pkg>`: hold a package for this run only. Repeat it for more than one.

## Holds

A held package is never bumped, at any level, and the report lists it as held with its reason.
Standing holds live in the aidd installation's user config, `~/.aidd/config.json`:

```json
{
	"dependencyHolds": {
		"typescript": { "reason": "Stay on TypeScript 6.0.3.", "version": "6.0.3" }
	}
}
```

The script always reads that file, whatever project it targets, so a hold applies even when no
`--skip` is passed, and a project's own config can't lift it. Before running, also pass `--skip`
for every hold the target project's own instructions name that the config doesn't already carry.

A configured hold names the exact version the package is held at (`6.0.3`, not a range). When the project resolves a
different version (someone already ran `bun update --latest`, say), the report lists it under
**Hold mismatches** in a dry run and an apply alike, and an apply refuses with nothing written
until that is settled. A `--skip` hold has no version: it keeps whatever is resolved now.

## Instructions

1. Run the dry run from the aidd checkout, or from `.aidd/skills/` where the skill is staged:

    ```bash
    bun <aidd-root>/skills/dependency-updates/scripts/dependency-updates.ts [app] [--skip <pkg>]...
    ```

    It prints the report's path, `<project>/.aidd/reports/dependency-updates-YYYY-MM-DD.md`.

2. Give the user the report's proposed updates, holds, skipped majors and audit result. Report
   the audit exactly as its status line says: a package is clean only when the audit completed.

3. Run with `--apply` only when the user asks to apply. The full test script runs as one of its
   checks, so where full test runs are scheduled (a shared machine or a team slot), get that slot
   first.

4. After an apply, report the commit, or why there was none, with the report's check table. When
   the report says a check is `missing`, the project's lane is unresolved: read its AGENTS.md
   Validation-by-Task section (or its documented equivalent), run what it requires for an
   ordinary change, and commit with the recommended message only if all of that passes.

5. When the bump was left uncommitted for any other reason, leave it in the tree for the user: do
   not revert it unless they ask, never run `git stash`, and never fold it into another commit.

## How targets are chosen

The script only proposes a target that is a stable release newer than the resolved version.
Prereleases (`-rc`, `-beta`, `-next` and the like) never qualify.

- **A range spec** (`^1.2.3`, `~1.2.3`) takes `bun outdated`'s Update column: the newest version
  its own range allows.
- **An exact pin** (`1.2.3`) takes the newest stable version in its resolved major, from
  `bun info <pkg> versions --json`.
- **With `--include-major`**, both take the newest stable version.
- **Any other spec** (`workspace:`, `catalog:`, git, tags, compound ranges) is listed as not
  changed.

Each update is classified patch, minor or major by comparing the resolved version with the target.
When a newer major exists but wasn't taken, the report says so.

**Pin policy.** A project whose `package.json` carries `spernakit_version` (Spernakit and the apps
derived from it) gets exact versions. Every other project keeps each spec's own style: `^` stays
`^`, `~` stays `~`, and an exact pin stays exact.

## What an apply does

1. It resolves the project's checks before changing anything:
    - `check-deps`, when the project has it;
    - the fast gate, `smoke:qc:fast`, which is required. A project without one can stand in its
      `lint`, typecheck (`typecheck`, `type-check` or `check:types`) and format-check
      (`format:check`, `check:format` or `format-check`) scripts, all three together;
    - the `test` script, which is also required.

    The script can't tell whether a fast gate already runs unit tests, so it always runs the
    test script. It can't read a test command from a project's prose instructions either, so a
    project without a `smoke:qc:fast` or `test` script is unresolved: the apply goes ahead, but
    the bump is left uncommitted for you to run the documented checks and commit by hand.

2. It refuses, with nothing written, when a manifest it would edit or the lockfile is already
   modified, or when a held package doesn't resolve the version it is held at.
3. It edits only the specs being bumped. If any edit can't be made cleanly, nothing is written.
4. It runs `bun install`, never `bun update --latest`, then re-reads the lockfile. Every bumped
   package must have resolved to its target, and every held package must have kept its version.
5. It runs every check, and records each command and its result in the report.
6. **It commits only when all of these hold:**
    - the tree was clean before the apply, with nothing staged;
    - the install succeeded;
    - every resolution matched;
    - every check passed;
    - the install (whose lifecycle scripts run) left each manifest exactly as the apply wrote it;
    - no check rewrote a manifest or the lockfile after its resolutions were verified;
    - nothing outside the update changed while the install and checks ran (a formatter or snapshot
      rewrite, say), apart from this skill's own reports.

    The commit is one `chore(deps):` commit limited, by pathspec, to exactly the files the apply
    wrote, so nothing else that happens to be staged goes with it. It is made through the
    project's own hooks; if those hooks change a committed file from the verified bytes, the
    commit stands but the report flags it for review and the run exits non-zero. Otherwise the bump stays in the tree, uncommitted, and the report names
    what stopped the commit and gives the recommended message.

The script never edits a gate, `check-deps`, a lint or audit configuration, or
`audits/TS_STANDARDS.md`.

## What the script reads

- `package.json` at the project root, and every workspace manifest that `bun.lock` lists.
- `bun.lock`, for each dependency's resolved version.
- `bun outdated -r`. It has no JSON output, so a table this skill can't read stops the run rather
  than being guessed at.
- `bun info <pkg> versions --json`, for each package it may bump.
- The audit: the project's `audit:dependencies` script with `--json` when it has one, so its
  accepted advisories stay ignored; otherwise `bun audit --json`.
- `~/.aidd/config.json`, for `dependencyHolds` and `applicationsRoot`.
