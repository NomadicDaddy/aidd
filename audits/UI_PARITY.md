---
title: 'UI Parity Comparison Audit'
last_updated: '2026-12-27'
version: '1.5'
category: 'Architecture'
priority: 'High'
estimated_time: '2-3 hours'
frequency: 'As needed (post-rebuild, migration, rewrite)'
lifecycle: 'migration'
applicability: 'codebase'
---

# UI Parity Comparison Audit

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md) - read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

This audit compares the current application's UI against a reference codebase (previous version, backup, or pre-rebuild snapshot) to identify missing, degraded, or relocated features. It produces a structured gap analysis and one record for each actionable gap.

**Who writes the records.** When aidd runs this audit, the session is read-only: it returns each MISSING or DEGRADED gap as a finding in `AIDD_RESULT.auditFindings` and the report as `reportMarkdown`, and aidd writes the feature records, the report file and their ids. In that case Steps 6, 8 and 9 below describe the content, not files to write. They apply as written only when the comparison is done by hand outside an audit run.

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Pre-Audit Setup](#pre-audit-setup)
3. [Audit Objectives](#audit-objectives)
4. [Scope](#scope)
5. [Methodology](#methodology)
6. [Audit Checklist](#audit-checklist)
7. [Report Template](#report-template)
8. [Deliverables](#deliverables)

## Prerequisites

This audit is off by default for every project. A project that needs it turns it on in `/.aidd/audit-profile-overrides.json` and names its reference.

The target project's `/.aidd/project.md` **must** include a `ui_parity_reference` directive specifying the absolute path to the reference codebase:

```
## UI Parity Reference
ui_parity_reference: /path/to/myapp.old
```

Acceptable reference sources are not limited to a sibling directory on disk. Any of the following may back the directive, as long as it resolves to a readable frontend tree or a documented route/screenshot baseline artifact:

- A local path to a previous version, backup, or pre-rebuild snapshot
- A checked-out git tag, branch, or worktree of an earlier release
- A prior release archive extracted to a temporary directory
- A screenshot/route baseline captured before the rebuild (used as the comparison reference when no source tree survives)

**Without a usable reference (required behavior)**: the audit ends with one of two results, and stops before route inventory, route-map validation, or current-app feature checks.

- **No directive: not applicable.** The project names nothing to compare with. In an aidd run, answer with `auditStatus: "not_applicable"`, a `notApplicableReason` that says `.aidd/project.md` has no `ui_parity_reference`, and an empty `auditFindings`. By hand, record "Not applicable - no reference configured" in the report and CHANGELOG.md. aidd then leaves the audit out of `--audit-all` until that report goes stale by age or code changes. After adding a reference, start the audit by name (`--audit UI_PARITY`) so that it is picked up at once.
- **A directive whose reference cannot be read: could not run.** The project does have something to compare with, so the audit is still owed. In an aidd run, answer with `auditStatus: "unavailable"`, an `unavailableReason` that names the path and what failed, and an empty `auditFindings`. The audit stays stale until the reference can be read.

In both cases:

- Do **not** emit a numeric score or score-like value (no `100/100`, no `N/A` masquerading as a passing grade).
- Do **not** emit issue counts (`0 Critical`, `0 High`, etc.) or route-match commentary.
- Do **not** generate feature.json files or recommendations.
- Do **not** simulate the comparison. A parity comparison cannot be simulated - there is nothing to compare against - so simulated runs are forbidden for this audit.

Do not guess or assume a reference path.

## Pre-Audit Setup

Before comparing UI surfaces:

1. Read `/.aidd/project.md` and extract `ui_parity_reference:`.
2. Resolve the directive to one of these concrete reference types:
    - A source tree with readable route/page/component files.
    - A checked-out tag, branch, worktree, or extracted release archive with a readable frontend.
    - A route/screenshot baseline with enough page-level evidence to compare visible features.
3. Without a directive, or with one that resolves to none of these, return only the matching result described above.
4. If a screenshot/route baseline is used, identify the baseline files in the report and limit findings to gaps supported by those artifacts.

## Audit Objectives

- Build a complete UI surface inventory for both **reference** and **current** codebases
- Compare inventories to identify gaps, degradations, and relocations
- Generate actionable feature.json files for MISSING and DEGRADED items
- Produce a structured audit report for human review

## Scope

### In Scope

- Frontend routes and page components
- Navigation structure (navbar, sidebar, menus)
- Forms, modals, and dialogs per page
- Data tables, lists, and their capabilities (search, filter, sort, pagination, virtual scroll)
- Charts, visualizations, and analytics widgets
- Reusable shared components (`components/shared/`, `components/ui/`)
- API endpoints called from the frontend
- Feature gating and role-based UI visibility
- Keyboard shortcuts and accessibility features

### Out of Scope

- Backend-only logic (covered by other audits)
- Database schema differences
- CSS/styling changes (unless functional: broken layouts, missing responsive behavior)
- Build tooling or configuration differences
- Test files and test infrastructure

## Methodology

### Step 1: Extract Reference Path

1. Read `/.aidd/project.md`
2. Extract the line matching `ui_parity_reference:` (case-insensitive)
3. Validate that the reference exists and is either a readable frontend tree or a documented route/screenshot baseline
4. If the line is missing, end as not applicable; if its reference cannot be read, end as could not run (see Prerequisites)

### Step 2: Inventory Reference App UI

Systematically catalog every UI surface in the **reference** codebase:

#### 2a. Routes & Pages

- Find all route definitions (React Router, file-based routes, server routes that render pages)
- For each route, identify:
    - Path pattern (e.g., `/reports/:id`)
    - Page component file
    - Required authentication/role

> **Stack note**: Read each app's own router. Spernakit-derived targets (React 19 + Vite + React Router) have no Next.js: their routes are React Router definitions. A reference on another stack can use Next.js app/pages, file-based routes or server templates.

#### 2b. Per-Page Feature Inventory

For each page, catalog:

- **Data display**: Tables, lists, cards, grids - note column definitions, virtual scroll, pagination
- **Data interaction**: Search inputs, filter dropdowns, sort controls, favorites/bookmarks
- **Forms**: Create/edit modals, inline forms - note field names, validation, dynamic fields
- **Actions**: Buttons, bulk operations, import/export, delete confirmations
- **Visualizations**: Charts, graphs, metrics cards, progress indicators
- **State management**: Loading skeletons, empty states, error boundaries

#### 2c. Navigation & Layout

- Menu items (navbar, sidebar, user menu)
- Breadcrumbs, tab navigation
- Layout modes (full-width, sidebar, responsive breakpoints)

#### 2d. Shared Components

- Reusable components in `components/shared/`, `components/ui/`
- Note which pages use each shared component

> **Stack note**: In the Spernakit stack, `components/ui/` holds shadcn/ui primitives imported directly (no barrel/index re-export) and `components/shared/` holds app-level reusable components - match this layout when inventorying the current app.

### Step 3: Inventory Current App UI

Perform the identical inventory (Steps 2a - 2d) on the **current** codebase. Look for each reference feature by what it does as well as by its name: a rebuild often renames a component or moves it into a tab, a menu or a dialog, and a name that is not found is not yet a missing feature.

#### 3a. Record the Build Identity (BLOCKING)

Parity evidence is valid only for the build it was taken from. Before any gap is classified or filed, record what was actually inspected:

- **Source inventory**: the commit hash of the current tree and whether it has uncommitted changes. Record the same for the reference when it is a git checkout; otherwise record the archive or baseline artifact name and date.
- **Running app, preview, deployment, or screenshots**: the identity of the build that served the pages - a commit hash, version string, or content marker exposed by the build (a build stamp, an asset hash, or text that exists only after the change under review). Show that this build includes the change under review by matching that identity against the current tree.

A running instance is not proof of a current build: a built preview, a cached bundle, or a deployment that has not picked up the latest commit keeps serving the old UI. If the build identity cannot be established, or it does not include the change under review, rebuild or redeploy and capture again. Do not file gaps from that evidence - a stale build reports gaps that are already fixed.

### Step 4: Compare and Classify

For each item in the reference inventory, classify its status in the current app:

| Classification | Meaning                                                       | Action                |
| -------------- | ------------------------------------------------------------- | --------------------- |
| **MISSING**    | Exists in reference, absent in current                        | Generate feature.json |
| **DEGRADED**   | Exists in both but current is significantly reduced           | Generate feature.json |
| **RELOCATED**  | Moved to different page/structure but functionally equivalent | Note in report only   |
| **NEW**        | Exists only in current (not in reference)                     | Note in report only   |

**DEGRADED criteria** - classify as degraded if the current version:

- Removed search/filter/sort capabilities
- Removed form fields or validation
- Replaced rich components with plain elements (e.g., chart → text, SQL editor → textarea)
- Removed interactive features (favorites, bulk operations, keyboard shortcuts)
- Removed role-based feature gating
- Removed keyboard operation, accessible names or other accessibility behavior
- Lost error, empty or loading states, or a confirmation before a destructive action
- Lost a URL that used to work: a bookmarked route or filter that now leads nowhere

A feature that was removed on purpose is not a gap. Check the changelog, the spec and closed feature records for a decision to drop it, and list it in the report with that source instead of filing it. Without such a record it stays MISSING.

### Step 5: Check for Existing Features

Before generating new feature.json files, scan `/.aidd/features/*/feature.json` for existing features that already cover the gap. Deduplicate by matching:

- Same page/component reference in description
- Same functional gap (e.g., "search on Reports page")

Skip generation if an open feature (`passes` is not `true` and `status` is not `completed`) already covers the gap.

### Step 6: Generate Feature Files

In an aidd run, return each MISSING or DEGRADED item as a finding with `title`, `severity`, `affectedFiles`, `spec` and a `description` whose evidence line starts with `Verified:`. aidd assigns the id and the priority. By hand, create a feature.json in `/.aidd/features/` as follows.

**Directory naming**: Use a clean descriptive kebab-case slug - **no prefix, no date stamp** (e.g., `reports-search-filtering/`).

**Feature.json template**. `description` keeps what changed and begins with a `Verified:` line citing the deciding `file:line` in the current app; for something that is absent, cite the reference's `file:line` and the scoped search of the current app that found nothing (`searched frontend/src/**/*.tsx for exportReport, found none`). A description with no evidence line is rejected.

```json
{
	"affectedFiles": ["frontend/src/pages/Reports.tsx"],
	"category": "Frontend",
	"createdAt": "{ISO_TIMESTAMP}",
	"dependencies": ["{existing_feature_ids}"],
	"description": "Verified: frontend/src/pages/Reports.tsx:40 no longer offers the search the reference page has.",
	"id": "{descriptive-slug}",
	"passes": false,
	"priority": 1,
	"spec": "1. Verify ...\n2. Verify ...\n...",
	"status": "backlog",
	"title": "{concise title}",
	"updatedAt": "{ISO_TIMESTAMP}"
}
```

**NOTE: In a record written by hand, the `id` field MUST be the plain descriptive slug and match the directory name (no `audit-` prefix, no timestamp).**

> **Formatting note**: The key order shown above is illustrative only. On-disk `feature.json` files are normalized with prettier sort-json (alphabetically sorted keys, tabs), not the runtime's id-first serializer. Run `prettier --write` on each generated file before commit; the displayed order does not need to be preserved by hand.

Add the record to `/.aidd/roadmap.json` under an existing milestone in the same edit; a feature without a milestone fails validation.

**Priority mapping** (the rank of a record written by hand; a finding from an aidd run gets its priority from [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md)):

| Gap Severity | Priority | Examples                                                  |
| ------------ | -------- | --------------------------------------------------------- |
| Critical     | 1        | Core page features, primary CRUD, key workflows           |
| High         | 1        | Search/filter/sort, parameter forms, chart visualizations |
| Medium       | 2        | Shared components, virtual scroll, caching toggles        |
| Low          | 3        | Minor polish, micro-interactions, optional shortcuts      |

**Dependency rules**:

- Link to existing page feature (e.g., reports-search-filtering → reports-page)
- Link to existing backend service feature if the gap requires API support
- Only reference features that exist (verify by checking features directory)

**Spec writing conventions**:

- Numbered list of "Verify" statements
- Each statement describes one testable behavior
- Be specific about element names, API endpoints, and user interactions
- Include both happy path and edge cases

### Step 7: Generate Audit Report

Use this body for `reportMarkdown`, or by hand for `/.aidd/audit-reports/UI_PARITY-{YYYY-MM-DD}.md`. aidd adds its own metadata comment at the top of the file it writes; keep it if you edit such a file. In an aidd run the ids do not exist yet, so name each gap by its finding title in the "Feature ID" column.

```markdown
# UI_PARITY Audit Report - {YYYY-MM-DD}

## Reference

- **Reference codebase**: {path}
- **Current codebase**: {path}
- **Reference identity**: {commit hash, or archive/baseline name and date}
- **Current build identity**: {commit hash + clean/dirty; for a running build, the marker observed and how it was matched to the tree}
- **Audit date**: {date}

## Executive Summary

- Total UI surfaces compared: {N}
- Missing: {N} | Degraded: {N} | Relocated: {N} | New in current: {N}
- Features generated: {N}

## Gap Analysis

### Critical & High Priority

| Page/Component | Classification | Gap Description | Feature ID |
| -------------- | -------------- | --------------- | ---------- |
| ...            | MISSING        | ...             | {slug}     |

### Medium Priority

| Page/Component | Classification | Gap Description | Feature ID |
| -------------- | -------------- | --------------- | ---------- |
| ...            | DEGRADED       | ...             | {slug}     |

### Relocated (No Action)

| Page/Component | Old Location | New Location | Notes |
| -------------- | ------------ | ------------ | ----- |
| ...            | ...          | ...          | ...   |

### Removed on Purpose (No Action)

| Page/Component | Decision (changelog, spec or record) |
| -------------- | ------------------------------------ |
| ...            | ...                                  |

### New in Current (Context Only)

| Page/Component | Description |
| -------------- | ----------- |
| ...            | ...         |

## Recommendations

- Priority order for implementation
- Suggested dependency groupings
- Any architectural considerations

---

**Auditor**: aidd Automated Audit
**Date**: {date}
**Audit Type**: UI_PARITY
```

### Step 8: Update Changelog

By hand only: add an entry to `/.aidd/CHANGELOG.md`. An aidd run does not touch it.

```markdown
## [{YYYY-MM-DD}] - UI_PARITY Audit

### Audit Results

- Compared against: {reference_path}
- Total gaps found: {N} ({critical} critical, {high} high, {medium} medium, {low} low)
- Feature files created: {N}
- Report: audit-reports/UI_PARITY-{YYYY-MM-DD}.md
```

### Step 9: Validate Generated Features

By hand only (aidd validates what it writes itself). Before completing the comparison, confirm every generated `feature.json` is valid:

1. Verify the reference path was a readable frontend tree or a documented baseline.
2. Normalize all generated files with `prettier --write` (sorted keys, tabs) and confirm with `prettier --check` on the `features/` directory.
3. Run feature validation from the aidd checkout:

    ```bash
    bun run start -- --project-dir {current} --check-features
    ```

4. Resolve any malformed-JSON or missing-required-field errors before marking the audit complete. Do not leave the backlog in an invalid state.

## Audit Checklist

### Critical Checks 🚨

- [ ] Build identity recorded for the reference and the current app, and any running build shown to include the change under review, before any gap was filed
- [ ] All routes in reference app have corresponding routes in current app
- [ ] Core CRUD operations exist for all primary entities
- [ ] Primary user workflows are complete end-to-end
- [ ] Navigation exposes all major features

### High Priority Checks

- [ ] Search and filtering capabilities match per page
- [ ] Form fields and validation match per form
- [ ] Chart/visualization components exist where reference had them
- [ ] Dynamic/parameterized features are preserved (e.g., report parameters)
- [ ] Role-based UI gating is consistent
- [ ] Keyboard operation and accessible names are preserved
- [ ] Bookmarked routes and filter URLs still work or redirect
- [ ] Every gap was checked against recorded decisions to remove the feature

### Medium Priority Checks 📋

- [ ] Shared/reusable components exist in current (DataTable, StatusBadge, etc.)
- [ ] Virtual scroll and performance optimizations preserved
- [ ] Caching and optimization toggles preserved
- [ ] Global search integration present

### Low Priority Checks 💡

- [ ] Keyboard shortcuts match
- [ ] Loading skeletons and empty states consistent
- [ ] Micro-interactions and animations preserved

## Report Template

See Step 7 above for the full report template.

## Deliverables

### Required Outputs

1. UI parity gap report at `.aidd/audit-reports/UI_PARITY-YYYY-MM-DD.md` (or the "not applicable" or "could not run" result from [Prerequisites](#prerequisites) when there is no usable reference)
2. One finding for each MISSING or DEGRADED gap. By hand: feature.json files, mapped in the roadmap, validated via `--check-features` and normalized with prettier
3. By hand only: a CHANGELOG entry in `.aidd/CHANGELOG.md`

### Success Criteria

- [ ] A reference codebase or documented baseline was resolved, or the audit ended as not applicable (no directive) or could not run (unreadable reference) with no score, issue counts, recommendations, or simulated comparison
- [ ] The report records the build identity of the reference and the current app; no gap rests on evidence from a build not shown to include the change under review
- [ ] Every reference route/page/component was classified (MISSING/DEGRADED/RELOCATED/NEW)
- [ ] No duplicates of gaps already covered by an open feature
- [ ] In an aidd run: nothing was written to `.aidd/`, and every finding has a `Verified:` line
- [ ] By hand: all generated feature.json files pass `--check-features` and are prettier-normalized, the report is at the correct `UI_PARITY-YYYY-MM-DD.md` path and the CHANGELOG is updated
