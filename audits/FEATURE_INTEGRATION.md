---
title: 'Feature Integration and Reachability Audit'
last_updated: '2026-12-26'
version: '1.6'
category: 'Core Quality'
priority: 'High'
estimated_time: '1-2 hours'
frequency: 'Per-feature and Quarterly'
lifecycle: 'development'
description: 'Detect features that are fully built but not wired into user-facing application paths'
---

# Feature Integration and Reachability Audit Framework

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Executive Summary

**🎯 Critical Integration Priorities**

- **End-to-End Reachability**: Every feature must be accessible from a user-facing path (UI navigation, CLI command, scheduled job)
- **Cross-Boundary Verification**: Every backend endpoint has a real consumer (frontend, CLI, webhook sender, integration or probe); every frontend page has a route and a user path to it
- **No Library Code**: Services, utilities, and abstractions must have an immediate consumer, not "for future use"

**📋 Essential Standards (Required)**

- **Tracer Bullet Development**: Wire the integration path first, then build the implementation
- **Feature Observability**: Every feature should be verifiable through access logs or route manifests
- **Consumer Contracts**: Before a feature ships, a concrete consumer must exist or be committed

**⚡ Detection Requirements**

- **Entrypoint Traversal**: Trace reachability from app entrypoints, not just import references
- **Route Manifest Completeness**: Frontend routes, backend routes, and navigation links must align
- **Schema-to-UI Path**: Every database table with writes must have a reachable read path

### Spernakit File Path Reference

| Concept                      | Spernakit Actual Path                                                                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend route registration   | `backend/src/routes/domain.ts` (the `domainRoutes` chain and the aggregators it mounts), which `create-api-app.ts` mounts; WebSocket routes in `app.ts`   |
| Frontend route configuration | `frontend/src/routes/routeGroups.tsx` and `settingsRoutes.tsx`; `frontend/src/routes.tsx` only assembles them                                             |
| Frontend lazy page imports   | `frontend/src/routes/lazyPages.ts`                                                                                                                        |
| Frontend API modules         | `frontend/src/api/` (one file per domain)                                                                                                                 |
| Frontend pages               | `frontend/src/pages/{domain}/`                                                                                                                            |
| Navigation components        | `frontend/src/components/layout/`: `navConfig.tsx` holds the destinations. Tabs and the command palette (`routes/commandPaletteRoutes.tsx`) are paths too |
| Shared types                 | `shared/src/`                                                                                                                                             |

A derived app on an older template version may still register its routes in `create-api-app.ts` or
its route objects in `routes.tsx`. Read the app's own files; the invariant is the same.

### aidd File Path Reference

aidd does not follow Spernakit's `routes/domain.ts` / `routes/lazyPages.ts` convention. When
applying this audit to the aidd repository, substitute the following paths:

| Concept                      | aidd Actual Path                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| Backend route registration   | `backend/src/server.ts`                                                                   |
| Frontend route configuration | `frontend/src/App.tsx`; the path strings are in `shared/src/contracts/frontend-routes.ts` |
| Frontend lazy page imports   | `frontend/src/App.tsx` (`lazy(() => ...)`)                                                |
| Frontend API modules         | `frontend/src/api/` (one file per domain)                                                 |
| Frontend pages               | `frontend/src/pages/{domain}/*Page.tsx`                                                   |
| Navigation components        | `frontend/src/components/layout/`: the destinations are in `nav-destinations.ts`          |
| Shared types                 | `shared/src/`                                                                             |

The automated baseline check for aidd is `bun run check:feature-integration` and resolves to
`scripts/check-feature-integration.ts`, which validates that the `create*Routes` and `*RouteGroup`
factories in `backend/src/routes/*.ts` are reached by a `.use()` chain from
`backend/src/server.ts`, and that `frontend/src/pages/**/*Page.tsx` files are imported in
`frontend/src/App.tsx`.

## Relationship to DEAD_CODE.md

This audit addresses a distinct problem from traditional dead code detection:

| Aspect                     | [DEAD_CODE.md](./DEAD_CODE.md)         | FEATURE_INTEGRATION.md                                                        |
| -------------------------- | -------------------------------------- | ----------------------------------------------------------------------------- |
| Core question              | "Is this file imported by anything?"   | "Is this feature reachable by a user?"                                        |
| Detection method           | Import reference analysis (grep)       | Entrypoint reachability traversal (graph)                                     |
| Typical finding            | Orphaned utility function, unused hook | Complete feature island with tests and docs                                   |
| Why standard tools miss it | They don't; import analysis catches it | Feature components import _each other_, so import analysis sees them as alive |
| Prevention                 | Delete unused files                    | Wire integration before building internals                                    |
| False positive risk        | Dynamic imports, reflection            | Intentionally staged/experimental features                                    |

**Key insight**: A "Cathedral of Dead Code" passes DEAD_CODE.md's checks because all modules within the feature island reference each other. The code is internally coherent; it simply has no door connecting it to the rest of the application.

## Table of Contents

1. [Spernakit File Path Reference](#spernakit-file-path-reference)
2. [aidd File Path Reference](#aidd-file-path-reference)
3. [Relationship to DEAD_CODE.md](#relationship-to-dead_codemd)
4. [Pre-Audit Setup](#pre-audit-setup)
5. [Scope](#scope)
6. [Methodology](#methodology)
7. [Detection Techniques](#detection-techniques)
8. [Code Review Red Flags](#code-review-red-flags)
9. [Prevention Strategies](#prevention-strategies)
10. [Audit Checklist](#audit-checklist)
11. [Report Template](#report-template)
12. [Deliverables](#deliverables)
13. [Usage Notes](#usage-notes)

## Pre-Audit Setup

Discover the target's actual composition roots and user paths first. The template examples below
do not require another target to adopt Elysia, React Router, a database, or the named scripts.
Endpoints may serve a frontend, CLI, webhook sender, integration or another real consumer. Detail,
create, report and not-found pages may be reached through in-page links or redirects instead of
primary navigation. Data used for audit, expiry, exports or external delivery need not have a UI
read path. Trace the intended consumer before declaring an island. Apply these qualifications to
every matrix and checklist below, and record inapplicable surfaces with evidence.

### Automated Baseline Check

Run the project's built-in feature integration check first to identify the most common gaps
automatically:

```bash
bun run check:feature-integration
```

In both repositories it catches two classes of integration drift:

- Backend: route plugins exported from `backend/src/routes/` that no `.use()` chain reaches from
  the composition root (Spernakit: `create-api-app.ts` and `app.ts`; aidd: `backend/src/server.ts`)
- Frontend: `*Page.tsx` components under `frontend/src/pages/` not imported in the project's
  page import file (Spernakit: `frontend/src/routes/lazyPages.ts`; aidd: `frontend/src/App.tsx`)

In Spernakit and derived apps the same script also fails on a forbidden skeleton import path, on a
shared module that imports from `pages/`, and on manual React memoization without a file-level
`'use no memo'` directive. Those say nothing about reachability. Read the script's header in the
target for the checks it really runs.

#### What the Automated Check Does NOT Cover

A green `check:feature-integration` is **not** a passing audit. For reachability the script
validates only the two classes of drift above. An imported page is not yet a routed page: the
script does not check that a route object uses it. It does **not** perform the cross-boundary
traversal that is the core of this audit. The following remain **manual-only** and must still be
verified by reading the actual files:

- **Navigation-link coverage**: a routed page with no sidebar/menu link (Partial Cathedral)
- **Consumer-to-endpoint pairing**: a registered endpoint with no real consumer, or an API module
  that targets no registered endpoint
- **Offered actions the server refuses**: a control shown for a state or role in which its endpoint
  always answers with a refusal
- **Agreement between entry surfaces**: a page that one menu hides and another still offers
- **DB-table read/write reachability**: a table written by reachable code but never read (or vice
  versa)
- **Configuration orphans**: config keys with no `getConfig()`/`getSecret()` read in reachable code
- **WebSocket and cron/scheduled-job output reachability**: see the Cross-Boundary Verification table

Do not stop at the green script; complete the [Cross-Boundary Verification](#3-cross-boundary-verification) table.

### Required Information

> **Note**: The commands below use Spernakit paths. When auditing aidd, substitute per the
> [aidd File Path Reference](#aidd-file-path-reference) table; run verbatim there, the route
> commands fail or miss most routes. A search that finds nothing is not an empty inventory: check
> the pattern against one route, link or table you know exists before you rely on it.

```bash
# Frontend route inventory (React Router route objects, not <Route path=...> elements)
grep -rnE "\bpath:" frontend/src/routes.tsx frontend/src/routes/

# Backend route inventory (Elysia): the main chain, the aggregators it mounts, and WebSocket
grep -rnE "\.use\(" backend/src/routes/ backend/src/create-api-app.ts backend/src/app.ts

# Navigation link inventory: `to:` in navigation data, `to=` on link elements
grep -rnE "\bto[:=]" frontend/src/components/layout/ --include="*.ts" --include="*.tsx"

# Frontend API module inventory
ls frontend/src/api/

# Database table inventory. Many tables are declared first and exported later, so do not search
# for "export const". The PostgreSQL mirror (schema-pg/) repeats the same tables.
grep -rnE "\bsqliteTable\(" backend/src/db/schema/

# Orphan module detection (cross-check only — orphan/dead-code detection is DEAD_CODE.md's job)
bunx knip
```

### Baseline Data

Before auditing, collect:

- **Route manifest**: Complete list of frontend routes from the route files and backend routes from the `.use()` chain
- **Navigation map**: All sidebar/menu/nav links, tabs and command palette entries, where they point, and the role or feature flag each one checks
- **API module list**: All frontend service modules that call backend endpoints
- **Schema inventory**: All database tables and their read/write consumers

## Scope

### What This Audit Covers

- Features that are internally coherent (imports resolve, tests pass) but unreachable from user-facing paths
- Backend endpoints defined in route files that no `.use()` chain reaches from the API app
- Frontend pages that exist in `pages/` but have no route object
- Frontend pages routed but not linked from any navigation component
- Services with complete implementations but no consumer outside their own feature directory
- Database tables/columns populated by seed scripts or migrations but never queried by reachable code

### What This Audit Does NOT Cover (handled by DEAD_CODE.md)

- Orphaned files with zero imports anywhere
- Unused utility functions or hooks with no internal consumers
- Dead exports within otherwise-used files
- Unreferenced type definitions

## Methodology

### 1. Entrypoint Enumeration

Identify all user-facing entrypoints:

- **Frontend**: route definitions, navigation components (sidebar, menu, breadcrumbs, tabs, command palette), lazy-loaded route splits
- **Backend**: route registrations in the API app, cron/scheduled job registrations, WebSocket handler registrations
- **CLI**: Command registrations (if applicable)

### 2. Forward Reachability Analysis

From each entrypoint, trace the full import/call chain forward:

- Start at each registered route or navigation link
- Follow imports through pages → components → hooks → services → API modules
- Map which backend endpoints each frontend API module calls
- Map which database tables each backend service queries

Any file NOT reachable from any entrypoint is a candidate for investigation.

### 3. Cross-Boundary Verification

Verify that integration surfaces are complete across boundaries:

| From                    | To                           | Check                                                                                  |
| ----------------------- | ---------------------------- | -------------------------------------------------------------------------------------- |
| Backend route file      | API app (`routes/domain.ts`) | Does a `.use()` chain reach it, directly or through an aggregator?                     |
| Backend endpoint        | Real consumer                | Does an API module, CLI, webhook sender, integration or probe call this endpoint?      |
| Frontend API module     | Mounted component            | Is the module imported by a routed page/component?                                     |
| Frontend page           | Route files                  | Does a route object render it?                                                         |
| Frontend page           | `routes/lazyPages.ts`        | Is the page component lazy-imported?                                                   |
| Frontend route          | Navigation                   | Is there a link in sidebar/menu/nav, or another user path?                             |
| Offered action          | Endpoint's own rules         | Does the server accept it for every state and role in which the control is shown?      |
| Entry surface           | The other entry surfaces     | Do menu, tabs, command palette and links apply the same role, feature flag and routes? |
| Database table (writes) | Reachable service            | Is the writer called from a registered endpoint?                                       |
| Database table (reads)  | Reachable service            | Is the reader called from a registered endpoint?                                       |
| WebSocket channel       | Frontend subscriber          | Does a frontend client subscribe to this channel?                                      |
| Cron/scheduled job      | Reachable output             | Does its result reach a user (UI surface or notification)?                             |

For the offered-action row, compare the condition that shows the control with the condition the
server enforces. A choice list (scopes, statuses, tables, limits) belongs in one shared source that
both sides read; two hand-kept copies drift apart. A refusal that depends on something the page
cannot know in advance, such as another user's concurrent change, is not a finding.

#### 3.1 Cross-Boundary Verification is MANDATORY, Not Advisory

Every row in the table above MUST be checked by **reading the actual file**, not inferred from file names or directory listings.

**Before claiming "no frontend caller" for a backend endpoint:**

1. Read the frontend API directory (`frontend/src/api/`) and grep for the endpoint path string
2. Check for dynamic API calls that construct the URL at runtime (e.g., template literals, config-driven URLs)
3. Check for hook wrappers (e.g., `useHealthChecks.ts` wrapping `api/health.ts` calls)
4. Check for TanStack Query usage that may call the API module indirectly
5. Check the other consumers: CLI commands, scripts, webhook senders, integrations and health probes

**Before claiming "no backend endpoint" for a frontend page:**

1. Read the route registration file (`routes/domain.ts`, then the aggregators it mounts) and grep for the route import
2. Check for catch-all routes or parameterized routes that may serve the path
3. Verify the page isn't a client-only page (settings UI, about page) that doesn't need a backend endpoint

**Evidence requirement:** Each finding MUST include the specific grep commands run and their results, proving the integration gap exists. A finding that says "no frontend caller found" without showing the search performed is INVALID.

### 4. Classification

- **Cathedral** 🚨 (Critical/High): Complete feature with service layer, routes, pages, possibly tests and documentation, but no integration into the live application. All internal references resolve; the island is self-consistent.
- **Partial Cathedral** ⚠️ (Medium): Some layers wired, others dangling. Examples: backend endpoint exists and is registered but nothing calls it; a control is shown whose action the server always refuses; page exists and is routed but has no navigation link.
- **Dormant Feature** 📋 (Low): Intentionally built but not yet activated. **Must have explicit documentation** (ticket, comment, approved rollout/activation plan, or explicitly approved feature flag) justifying the dormant state. Undocumented dormant features are reclassified as Cathedrals.

## Detection Techniques

### Static Archaeology

**Dependency Graph from Entrypoints**

Unlike import-based dead code detection (which looks for zero inbound edges), Cathedral detection requires _forward traversal from known entrypoints_:

```
Route objects → Pages → Components → Hooks → API Services → Backend Endpoints → DB Queries
API app .use() chain → Route files → Services → DB Queries
```

Modules reachable from these chains are alive. Modules that import each other but are NOT in any chain are Cathedral candidates.

**Route Definition Scraping**

Generate a complete list of registered routes from both layers:

- Frontend: Extract all `path` values from the route objects (Spernakit: `routes/routeGroups.tsx`, `settingsRoutes.tsx`)
- Backend: Extract all `.use()` registrations from the API app and its aggregators, and the prefix/path values within each route file
- Compare: Every backend path should have a real consumer; every frontend route should render a reachable page

**Configuration Orphans**

Check for feature-related configuration that is never consumed:

- Config keys in `config/{app-slug}.json` with no corresponding `getConfig()` read (or `getSecret()` for split-secret refs) in reachable code
- Environment variables or feature settings defined but never read
- Database columns written to but never read (or vice versa) by reachable code

**The Integration Test Coverage Trap**

High unit test coverage combined with low integration/E2E test coverage is a prime breeding ground for Cathedrals. Unit tests validate that the island's internal logic works; they say nothing about whether the island is connected to the mainland.

✅ Good: Integration test navigates to the feature via the UI and exercises the full stack
❌ Bad: Unit tests for the service, unit tests for the component, but no test that connects them through an actual route

### Immediate Triage (for inherited codebases)

1. **Route tracing**: Enumerate actual composition roots and trace each route to its intended frontend, CLI, webhook or integration consumer. Missing primary navigation alone does not make a detail, create, report or not-found route an island.
2. **Reachability evidence**: Trace calls and existing runtime or test evidence without editing source. Missing log activity alone does not prove an island. Any additional instrumentation requires separately authorized disposable isolation; never inject logging into the audited target.
3. **Data-consumer analysis**: Trace reads, retention, exports and external delivery. Data need not be displayed in the UI to serve a real consumer; establish its actual purpose before declaring it orphaned.

## Code Review Red Flags

Watch for these patterns in PRs; they are the moments when Cathedrals are born:

### The "Library" PR

A PR that adds a new service, utility, or module but makes **no changes to entrypoint files** (route registration, route objects, navigation components). The description says "Added the `PaymentOrchestrator` service" but `checkout.tsx` is untouched.

✅ Good: PR adds `paymentService.ts` AND wires it into the checkout route AND adds a navigation path
❌ Bad: PR adds `paymentService.ts` with complete logic and tests but no consumer

### The "Extensible" Trap

Abstractions designed for hypothetical future use: "We'll wire this up when we build the admin panel." Unless the _next_ PR in the stack is already visible and committed, this abstraction is a Cathedral in the making.

✅ Good: Abstraction is introduced alongside its first consumer in the same PR
❌ Bad: "This provides a foundation for future features", with no concrete consumer committed

### Missing Entrypoint Imports

In a new feature PR, check whether the feature's top-level module is imported in an entrypoint:

- New route file → is it `.use()`'d in `routes/domain.ts` or in an aggregator it mounts?
- New page component → is it imported in `lazyPages.ts` and used by a route object?
- New sidebar item → is it rendered in the navigation component?

If none of these imports exist, the feature is DOA regardless of code quality.

### Documentation-First Islands

The README or docs are updated with usage examples and feature descriptions, but no actual route, page, or navigation link references the feature. The documentation describes a capability that users cannot access.

✅ Good: Documentation links match actual UI navigation paths
❌ Bad: Docs describe "the reporting dashboard" but no route to `/reports` exists in the route files

## Prevention Strategies

### Tracer Bullet Development

The first commit for any feature should be a **steel thread**: the thinnest possible vertical slice touching all layers:

1. Register the route in `routes/domain.ts` (backend) and in `routes/lazyPages.ts` and `routes/routeGroups.tsx` (frontend)
2. Add a navigation link in the sidebar/menu
3. Implement the smallest functional page and endpoint that satisfy a real user action
4. Verify that action through the UI and its real consumer/data path

Only after this wiring is proven do you build out the real implementation. This inverts the typical approach (build the service first, wire it later) and eliminates the window where Cathedral formation occurs.

### Integration Verification Checklist (per feature)

Before a feature is considered complete:

- [ ] Backend route registered in `routes/domain.ts` or in an aggregator it mounts
- [ ] Frontend route object added in `routes/routeGroups.tsx` or `settingsRoutes.tsx`, and the page imported in `lazyPages.ts`
- [ ] Navigation link added to sidebar/menu component
- [ ] Frontend API module calls the backend endpoint
- [ ] At least one integration test exercises the full path (UI → API → DB)
- [ ] Feature is accessible by navigating the application UI (not just direct URL)

### Feature Observability

Every feature should produce evidence of use:

- Access logs show requests to the feature's endpoints
- Route manifest diffs in CI detect when a route file exists without registration
- Automated checks compare `pages/` directory contents against the route objects

## Audit Checklist

### Critical Checks 🚨

- [ ] Every backend route file in `routes/` is reached by a `.use()` chain from the API app (Spernakit: `routes/domain.ts`; WebSocket routes: `app.ts`)
- [ ] Every frontend page in `pages/` has a route object in the target's route files
- [ ] All frontend API modules are called from at least one mounted, routed component
- [ ] No database tables exist without a reachable read and write path

### High Priority Checks ⚠️

- [ ] Every registered frontend route has a user path: a navigation entry, or for detail, create, report and not-found pages a link or redirect
- [ ] Shared types in `shared/` are consumed by at least one workspace package (backend or frontend); no orphaned shared exports
- [ ] No services exist without a consumer outside their own feature directory
- [ ] Cross-boundary verification complete: every backend endpoint has a real consumer (frontend, CLI, webhook sender, integration or probe)
- [ ] Every frontend API call targets a registered backend endpoint
- [ ] No control offers an action the server always refuses for the state or role in which it is shown
- [ ] Every entry surface (menu, tabs, command palette, links) applies the same role and feature-flag conditions

### Medium Priority Checks 📋

- [ ] Integration tests cover the full user path for each feature
- [ ] Feature documentation references actual working routes and navigation paths
- [ ] Config keys and settings are consumed by reachable code
- [ ] No "library" services exist without documented, committed consumers

### Low Priority Checks 💡

- [ ] Automated route manifest diffing integrated into CI or smoke:qc
- [ ] Feature observability (logging/metrics) verified for all features
- [ ] Dormant features have explicit documentation justifying dormant state

## Report Template

Create report: `.aidd/audit-reports/FEATURE_INTEGRATION-YYYY-MM-DD.md`.

```markdown
# Feature Integration Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Integration Health**: [Strong/Moderate/Weak]
**Total Features Analyzed**: [Number]
**Cathedral Features Found**: [Number]
**Partial Cathedrals Found**: [Number]
**Documented Dormant Features**: [Number]

### Key Findings

- Major Cathedral features (complete but unreachable)
- Partial integration gaps (missing navigation links, unregistered routes)
- Backend endpoints without a real consumer
- Frontend pages without navigation paths

## Detailed Findings

### Cathedral Features (Critical/High)

| Feature | Layers Present              | Missing Integration                             | Location                        | Remediation                      |
| ------- | --------------------------- | ----------------------------------------------- | ------------------------------- | -------------------------------- |
| [Name]  | Service, Route, Page, Tests | Not registered in routes/domain.ts; no nav link | `backend/src/routes/feature.ts` | Register route; add sidebar link |

### Partial Cathedrals (Medium)

| Feature | What's Wired       | What's Missing     | Location                        | Remediation              |
| ------- | ------------------ | ------------------ | ------------------------------- | ------------------------ |
| [Name]  | Backend registered | No frontend caller | `backend/src/routes/feature.ts` | Create API module + page |

### Dormant Features (Low - requires justification)

| Feature | Justification | Ticket/Issue | Review Date |
| ------- | ------------- | ------------ | ----------- |
| [Name]  | [Why dormant] | [Link]       | [Date]      |

## Cross-Boundary Matrix

| Backend Route  | Registered in the API app? | Frontend API Module? | Mounted Component? | Navigation Link? | Status     |
| -------------- | -------------------------- | -------------------- | ------------------ | ---------------- | ---------- |
| `/api/feature` | ✅                         | ✅                   | ✅                 | ✅               | Integrated |
| `/api/orphan`  | ✅                         | ❌                   | ❌                 | ❌               | Cathedral  |

## Recommendations

### Immediate

1. Wire or remove Cathedral features - they add maintenance cost with zero user value
2. Add navigation links for routes missing them

### Short-term

1. Implement route manifest diffing in CI
2. Add integration verification step to feature completion checklist

### Long-term

1. Adopt tracer bullet development for all new features
2. Schedule quarterly integration audits as part of hygiene

---

**Auditor**: [Name]
**Date**: [Date]
**Next Review**: [Date + 3 months]
```

## Deliverables

The audit should produce:

- Feature integration audit report at `.aidd/audit-reports/FEATURE_INTEGRATION-YYYY-MM-DD.md`.
- Route, navigation, API module, and schema inventory used for reachability analysis.
- Cross-boundary matrix showing backend routes, frontend callers, mounted components, and navigation links.
- Evidence commands and file references for each claimed gap.
- Feature JSON remediation files for confirmed Cathedral, Partial Cathedral, or undocumented dormant-feature findings.

## Usage Notes

This audit document is the source of truth for detecting and classifying feature integration gaps. It complements [DEAD_CODE.md](./DEAD_CODE.md); use both together for comprehensive coverage.

- **DEAD_CODE.md**: Finds code with zero import references (orphaned files, unused exports)
- **FEATURE_INTEGRATION.md**: Finds code with import references that form self-contained islands unreachable from user paths

Prevention rules derived from this audit belong to the project's own rules: its agent-instruction file and `.aidd/assertions.md`. `.aidd/project.md` holds project-local overrides only. In Spernakit, workflow integration is documented in `DEVELOPMENT.md` (Creating New API Endpoints, Creating New Pages and Task Completion sections).

---

**Version**: 1.6
**Last Updated**: 2026-12-26
