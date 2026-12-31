---
title: 'TypeScript Repo Standards Audit'
last_updated: '2026-12-26'
version: '1.5'
category: 'Core Quality'
priority: 'High'
estimated_time: '30-60 min'
frequency: 'Quarterly'
lifecycle: 'development'
description: 'Fleet-wide TypeScript toolchain conformance: tsconfig strictness, ESLint shape, Prettier identity, tool versions, and quality-gate script contract'
---

# TypeScript Repo Standards Audit

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

Verify that the target repository conforms to the workspace TypeScript toolchain standard. The standard itself is codified in `agents/typescript-standards.md` under the workspace root, which the workspace-root `AGENTS.md` points to; spernakit is the living baseline.

## Executive Summary

This is a tiered, fleet-wide conformance audit. Read the live spernakit and aidd manifests and
configuration before scoring: the versions below are a reviewed reference, but the live Canon
repositories decide whether a difference is current drift or an approved exception. Canon repos
must align on strictness; derived apps inherit the template exactly; independent TypeScript repos
conform as far as their stack permits without hiding failures surfaced by stricter configuration.

## Table of Contents

1. [Executive Summary](#executive-summary)
2. [Pre-Audit Setup](#pre-audit-setup)
3. [Applicability](#applicability)
4. [Checks](#checks)
5. [Intentional Differences Registry](#intentional-differences-registry-not-findings)
6. [Remediation Workflow](#remediation-workflow)
7. [Audit Checklist](#audit-checklist)
8. [Report Template](#report-template)
9. [Deliverables](#deliverables)

## Pre-Audit Setup

1. Read `agents/typescript-standards.md` under the workspace root, the TypeScript lines of the
   workspace-root `AGENTS.md`, and the target's local instructions.
2. Read spernakit's live `package.json`, `.prettierrc`, `.editorconfig`, `eslint.config.js`, and
   tsconfigs; read the corresponding aidd files for a Canon target.
3. Identify every tracked `package.json`, tsconfig, and tooling config with `rg --files`.
4. Capture the target's package manager and installed versions from its manifest and lockfile.
5. Record the target tier before running any checks.

## Applicability

This audit **self-scopes**: if the target has no `tsconfig.json` anywhere (excluding `node_modules/`), report N/A and stop. Audit-profile mapping has no language facet, so this check is the language gate.

| Tier      | Targets                                                                                                                                                                                                                                     | Bar                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Canon   | spernakit, aidd                                                                                                                                                                                                                             | Full conformance. Any strictness divergence between the two is a finding unless listed in the Intentional Differences registry.                             |
| B Derived | Spernakit-derived apps: establish origin from the root manifest's `spernakit_version`, the project's declared origin and workspace instructions; the template itself is Canon. A feature record's field alone does not establish derivation | Tooling configs byte-identical to spernakit; exact dependency pins. Project-specific `knip.json` entries are acceptable and are not findings.               |
| C Conform | all other active TypeScript repos                                                                                                                                                                                                           | Conform as practical. Missing pieces are findings; surfaced-but-unfixed code errors behind a newly aligned config are **known-deferred**, not new findings. |

The concrete tier assignments live in `agents/typescript-standards.md` under the workspace root, which is the private index — do not enumerate app names in this file.

Dormant repos (no commits in >12 months) and `*.old` archives are out of scope.

## Checks

### 1. Tool versions

Compare the target's devDependencies against the baseline. Spernakit's current `package.json` is
the baseline; the table below is a snapshot taken 2026-12-26, and the manifest wins wherever they
differ. The snapshot goes stale with every dependency update, so read the manifest first and never
file a finding from the table alone. A target a patch or minor release ahead of spernakit is not
behind; report it as drift only where the tier requires identical versions.

| Tool                 | Baseline |
| -------------------- | -------- |
| typescript           | 6.0.3    |
| eslint               | 10.17.0  |
| typescript-eslint    | 8.76.0   |
| prettier             | 3.10.3   |
| bun (packageManager) | 1.5.0    |

`engines.bun` is each project's own minimum and has no fleet value; it must not be above the
`packageManager` pin.

```bash
rg '"(typescript|eslint|typescript-eslint|prettier)"' -g 'package.json'
rg '"(packageManager|bun)"' -g 'package.json'
```

Tier B additionally requires **exact** pins (no `^`/`~`) for all dependencies. Spernakit itself
holds the same rule. aidd does not: its manifests are respected as they stand (see the registry
below), so a range specifier in an aidd workspace manifest is not a finding.

**The TypeScript 6 hold.** `typescript` is pinned to 6.0.3, the last 6.x release, on purpose, even
though the registry's `latest` is a 7.x release. typescript-eslint does not support TypeScript 7
yet, and the lint gate crashes under it. Check that instead of assuming it: the `typescript` peer
range of the installed typescript-eslint (`>=4.8.4 <6.1.0` through 8.77.0) says which compilers it
accepts. A wider range in a later release is a reason to ask for the hold to be reviewed, not to
move a target by itself. Until spernakit's manifest moves, a target on 6.0.3 is
current, a recommendation to upgrade to 7 is wrong, and a target already on 7 is the finding.
Downgrading typescript-eslint to make lint run under 7 is also a finding. The hold covers every
TypeScript repository in the workspace, whatever its tier, and a gate that passes under 7 does not
lift it: a repository with little typed code can lint clean on 7 and still be a finding. A
dependency update is the usual way a target gets there (`bun update --latest` moves `typescript`
to 7), so a recent dependency commit is the first place to look. Re-read the hold in the
workspace-root `AGENTS.md` and in `agents/typescript-standards.md` before scoring; it is lifted
there first.

### 2. tsconfig strictness matrix

The strictness matrix below is canonical. Every workspace tsconfig
(backend/frontend/shared/cli/scripts or root, whichever the target has) must have each of these in
effect:

`strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noUncheckedSideEffectImports`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `forceConsistentCasingInFileNames`, `esModuleInterop`, `allowSyntheticDefaultImports`, `resolveJsonModule`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `moduleResolution: bundler`, `target: ES2022`, `noEmit: true` (bun-runtime repos); frontend `lib` includes `ES2023`.

Use `git ls-files '*tsconfig*.json'` to enumerate the files, then inspect each one directly. Do not
infer repository-wide strictness from a single root tsconfig.

Judge the **effective** option, not the literal key:

- `bunx tsc --showConfig -p <tsconfig>` prints what a config resolves to after `extends`. Use it for
  a config that inherits (spernakit's `frontend/tsconfig.build.json` extends `tsconfig.app.json`).
- A solution-style file that only lists `references` (spernakit's `frontend/tsconfig.json`) compiles
  nothing itself. Score the configs it references, not the file.
- `allowSyntheticDefaultImports` is implied by `esModuleInterop: true`, `resolveJsonModule` by
  `moduleResolution: bundler`, and the strict-family flags (`noImplicitAny`, `strictNullChecks`,
  `strictFunctionTypes`) by `strict: true`. Neither Canon repository writes
  `allowSyntheticDefaultImports` out, and spernakit's `shared/tsconfig.json` doesn't write
  `resolveJsonModule`, so the absence of either key is not a finding; restating an implied flag is
  not one either. A flag that nothing implies and no config sets is. `--showConfig` doesn't print
  every implied value (it leaves out `resolveJsonModule`), so its silence proves nothing.
- `moduleResolution` is case-insensitive (`bundler` and `Bundler` are the same value).

Vite-node helper configs (e.g. `tsconfig.node.json` covering only `vite.config.ts`) may relax; note but do not score.
A scaffold or template tree that ships tsconfigs for generated projects (aidd's `scaffolding/`) is
audited as the product it generates, not as a workspace of the repository that carries it.

### 3. ESLint shape

- Flat config in `eslint.config.js`. Both Canon repositories build it with `defineConfig()` from `eslint/config` and extend `tseslint.configs.recommended`; the older `tseslint.config()` wrapper is equivalent, and neither form is a finding
- Root files glob covers `**/*.{ts,tsx,js,jsx}`, with a separate `**/*.js` block for plain JS. What that block does differs: spernakit's sets the Node globals, aidd's also turns off `no-require-imports`. Any type-safety rule switched off for TypeScript files is a finding
- `@typescript-eslint/no-explicit-any: 'error'`
- `eqeqeq: ['error', 'always']` — **no** `{ null: 'ignore' }` exemption
- `@typescript-eslint/unbound-method` enforced for TypeScript files and NOT disabled in any type-checked config (a workspace config such as `frontend/eslint.config.js` must not turn it off)
- perfectionist sorting, unused-imports, and the inline no-default-export plugin present
- `lint` script runs with `--max-warnings 0`; no hand-maintained file lists — directories/globs only
- The root `eslint.config.js` is itself linted, with `--report-unused-disable-directives` and zero warnings, inside the normal lint gate (`lint:config` in both Canon repositories). Confirm the `lint` script reaches it; a config nothing lints is a finding
- The `lint` script the full gate runs does not pass `--cache` where type-aware rules are on. A cached variant (`lint:fast`) is for the inner loop and the pre-commit hook only; see [QC_PIPELINE.md](./QC_PIPELINE.md) for why

### 4. Prettier identity

```bash
diff <path-to>/spernakit/.prettierrc .prettierrc && diff <path-to>/spernakit/.editorconfig .editorconfig
```

Tier A: every key must match except `tailwindStylesheet`, which names each repository's own
Tailwind entry file and is an intentional Canon difference. Compare the live files key by key; do
not rely on a remembered key count.
Tier B: `.prettierrc` and `.editorconfig` must be byte-identical to spernakit. Tier C: key values
(`useTabs`, `tabWidth: 4`, `printWidth`, `singleQuote`, `semi`, and `trailingComma`) must match;
the plugin set may vary with the stack.

### 5. Script contract

`package.json` must expose: `typecheck`, `lint`, `format:check`, and `smoke:qc` (or a documented qc equivalent; a target with no `smoke:qc` is judged on its lint, typecheck and format gates), plus `"preinstall": "bun scripts/require-bun.ts"` pointing at the no-dep guard (a bare `only-allow bun` is a finding: it needs a devDependency and bunx-downloads itself inside preinstall). Each must **execute** (a failing gate in Tier C is recorded, not hidden).

In workspace repos, run each workspace's gate **individually** wherever the root script chains workspaces with `&&`: the chain stops at the first failure and masks every workspace behind it. Read the root script first. Spernakit's `lint` and `typecheck` and aidd's `typecheck` are such chains; aidd's `lint` is a runner that lints every workspace and reports all failures, so its output already covers them. Record a per-workspace exit code and measured error/warning count. Never report a workspace clean without its actual measured count.

Run the scripts themselves for these measurements. A `[CACHED]` line from a cached gate replays an earlier pass against the same declared inputs; it is not a run, and it does not count as an executed gate here. Do not force the whole gate to get around that: `bun run typecheck`, `bun run lint` and `bun run format:check` invoked directly do not consult the gate's cache. After a dependency install, do not trust an ESLint `--cache` variant (`lint:fast`); its cache keys on file content and config, not on the type graph, so use the uncached `lint`.

## Intentional Differences registry (not findings)

- aidd: range specifiers in some workspace manifests (aidd is not held to exact pins; do not normalize them); bun:test unit tests in CI; `cli/` workspace; incremental frontend build (vs composite+references); perfectionist sorting rules switched off for `test/` only
- spernakit: no unit-test framework; its `test` and `test:*` scripts run standalone script tests, and crawltest covers the browser
- Not differences, so do not excuse a target for lacking them: both Canon repositories run a knip dead-code gate (`check:dead-code`), a cached `smoke:qc:fast` pre-commit subset, a Prettier `--cache`, and a cached `lint:fast` beside an uncached `lint`. Verify against the live scripts; this list is a reading taken 2026-12-26
- Canon CI: both aidd and spernakit read the Bun version from `package.json` via
  `bun-version-file`; a hardcoded workflow pin that drifts from the manifest is a finding
- Independent-by-design apps: a repo that follows spernakit conventions but self-declares as independent (registered `[react+vite]` rather than `[spernakit]` in its `.aidd/project.md`) audits as Tier C, not Tier B — the registry in `agents/typescript-standards.md` names them
- Tier B `knip.json`: project-specific `ignore`/`ignoreBinaries` entries

## Remediation workflow

The steps below describe recommended follow-up implementation, not actions to perform during
this audit. Report proposed changes and gate evidence; do not align configuration or fix code here.

1. Cite the exact config file and key for each finding (file:line, read from the live file at audit time).
2. Config fixes land per-repo, one commit per repo; Tier B fixes must keep configs byte-identical to spernakit (fix in spernakit first if the baseline itself is wrong).
3. Code errors surfaced by config alignment are fixed file-by-file — never bulk-scripted (workspace-root AGENTS.md, Code Quality Standards).
4. A Tier A divergence requires either (a) alignment, or (b) the user's explicit approval plus an entry in the Intentional Differences registry in both this file and `agents/typescript-standards.md`.

## Audit Checklist

- [ ] Tier determined and stated (or N/A: no TypeScript)
- [ ] Tool versions compared against live spernakit values; the TypeScript 6 hold applied, not flagged
- [ ] Every tsconfig in the repo checked against the strictness matrix by effective value
- [ ] Every ESLint shape check walked with the actual config open
- [ ] Prettier/editorconfig diffed, not eyeballed
- [ ] Script contract executed per workspace (not just the root chain), exit codes and measured counts recorded
- [ ] Findings exclude everything in the Intentional Differences registry

## Report Template

```markdown
# TypeScript Repo Standards Audit Report - YYYY-MM-DD

## Executive Summary

- Target and tier: [repo / Canon, Derived, or Conform]
- Overall result: [Pass / Findings / N/A]
- Live Canon baseline inspected: [file:line evidence]

## Findings

| Severity | Area                                   | Evidence    | Required alignment |
| -------- | -------------------------------------- | ----------- | ------------------ |
| [level]  | [tool/tsconfig/eslint/prettier/script] | [file:line] | [specific change]  |

## Gate Results

| Workspace | Command | Exit code | Errors | Warnings |
| --------- | ------- | --------- | ------ | -------- |
| [name]    | [gate]  | [code]    | [n]    | [n]      |

## Intentional Differences Applied

- [registry entry and evidence, or None]
```

## Deliverables

- A report that states the target tier, live Canon versions, and every inspected config.
- A `file:line` citation for each finding and each intentional-difference disposition.
- Per-workspace gate results with exit codes and measured error/warning counts.
- Valid `feature.json` records for confirmed actionable findings, using the shared severity mapping.
