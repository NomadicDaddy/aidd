---
title: 'Control Flow and Logic Evaluation Framework'
last_updated: '2026-12-26'
version: '1.8'
category: 'Core Quality'
priority: 'High'
estimated_time: '1-2 hours'
frequency: 'Quarterly'
lifecycle: 'development'
---

# Control Flow & Logic Evaluation Framework

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Executive Summary

This audit evaluates the correctness, clarity, and maintainability of control flow and business logic across the codebase. It covers branching decisions, error handling, state management, algorithmic efficiency, and cross-cutting concerns such as transactions and cache consistency.

**Critical priorities**:

- Control flow must correctly implement business requirements with no unreachable code or infinite loops.
- Error handling must be consistent, visible, and never silently swallow unexpected failures.
- Async work must not be silently dropped: no floating promises and no unguarded fire-and-forget calls.
- Concurrent state transitions (run/session lifecycle, heartbeat, reconciliation) must be guarded against interleaving.
- Multi-step data mutations must be atomic (transaction-wrapped, or routed through the worker command layer where the DB runs in a Bun worker).
- A read that failed or could not be judged must not be shown as an empty, zero, absent or signed-out result.

**Essential standards**:

- Where the target runs React Compiler, it handles memoization; manual `useMemo`, `useCallback`, or `React.memo` follows the target's own rule (see [Spernakit Applicability](#spernakit-applicability)).
- Runtime JSON parse failures must be handled at an appropriate boundary, locally or by a caller. Do not require a catch at every call or a permissive fallback where rejection is correct.
- Division operations must guard against zero divisors.
- Bare `catch {}` blocks are prohibited only when they swallow unexpected parse/decrypt/schema/IO failures without logging; a commented best-effort broadcast/notify path is not a finding.
- Nullish-vs-falsy checks must be correct (`??`/explicit `=== undefined` where `0`/`''`/`false` are valid), and discriminated-union switches must be exhaustive.
- _For apps with workspace/tenant scoping only_: workspace-scoped TanStack Query keys must include the active-tenant id to prevent cross-tenant data bleed.

**Requirements**:

- The codebase must achieve an overall Logic Quality Score of ≥4.0 for production code and ≥3.5 for development code.
- All Critical and High findings must have assigned owners and due dates before the audit is considered complete.

## Table of Contents

1. [Pre-audit Setup](#pre-audit-setup)
2. [Control Flow & Logic (Weight: 25%)](#1-control-flow--logic-weight-25)
3. [Complexity Reduction (Weight: 20%)](#2-complexity-reduction-weight-20)
4. [Workarounds & Technical Debt (Weight: 15%)](#workarounds--technical-debt-weight-15)
5. [Efficiency & Performance (Weight: 20%)](#efficiency--performance-weight-20)
6. [Data Flow & State Management (Weight: 10%)](#data-flow--state-management-weight-10)
7. [Dependencies & Architecture (Weight: 5%)](#dependencies--architecture-weight-5)
8. [Maintainability & Readability (Weight: 3%)](#maintainability--readability-weight-3)
9. [Testing & Debugging (Weight: 2%)](#testing--debugging-weight-2)
10. [Modern Best Practices](#modern-best-practices)
11. [Spernakit Applicability](#spernakit-applicability)
12. [Audit Checklist](#audit-checklist)
13. [Prioritization Methodology](#prioritization-methodology)
14. [Action Planning Templates](#action-planning-templates)
15. [Deliverables & Success Criteria](#deliverables--success-criteria)
16. [Report Template](#report-template)

## Pre-audit Setup

Establish the target's actual source roots, runtime and UI libraries first. React, Elysia, Drizzle,
TanStack Query and template paths below apply only where the target uses them. Audit mode does
not repair a failing baseline or launch a live dev server; use matching retained evidence or an
authorized isolated probe under AUDIT_METHODOLOGY. Record limits and continue static tracing.

Before beginning the audit, ensure the following:

1. **Quality baseline is recorded**:

    ```bash
    # Use a matching earlier result where one exists. Otherwise the gate the target's own
    # rules require; the full `smoke:qc` is for the cases those rules name.
    bun run smoke:qc:fast
    ```

    Record the baseline and any failure without repairing it; a failing or missing baseline does
    not stop the audit (AUDIT_METHODOLOGY, Execution boundary). Read the gate source reached from
    the target's package script; `scripts/smokestack/smokestack.json` is the Spernakit and aidd
    shape, not a universal path.

2. **Dynamic verification is authorized and isolated** (otherwise trace source only):

    ```bash
    # Read the actual launch script; do not run dev against a live instance for this audit.
    ```

3. **Required tools**:
    - `rg` (ripgrep) or `grep` for cross-file pattern searches
    - `bun` (package manager and runtime)
    - Access to the audit report template at the end of this file

    Run a positive control before trusting an empty search. A pattern search that returns nothing is evidence of absence only if it could have matched: confirm the search root is the target's real source root, that it scanned a non-zero number of files, and that the same pattern finds a known occurrence. A zero-file scan or a wrong-path search reads as "none found" and is an instrument error, not a clean result (see Phase 0, "Faithful", in [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md)).

4. **Scope boundaries**:
    - Complexity-only findings (cyclomatic complexity, function length, nesting depth) should be deferred to the [COMPLICATION.md](./COMPLICATION.md) audit.
    - Security-specific findings (injection, auth bypass) should be deferred to the [SECURITY.md](./SECURITY.md) audit.
    - Performance-specific findings (bundle size, query N+1) should be deferred to the [PERFORMANCE.md](./PERFORMANCE.md) audit.

### Required Artifact Files

Consult these before forming findings; they anchor what "correct" means for this codebase:

- `/.aidd/spec.md`: product source of truth. Logic that contradicts the spec is a high-priority finding; logic that simply lacks coverage in the spec is a documentation gap, not a logic defect.
- `/.aidd/assertions.md`: behavioral, data, and security invariants. Every "broken logic" finding must be checked against assertions before being filed: an assertion already covers it (raise severity and cite the rule), or no assertion exists (the finding is novel; note the gap).
- `/.aidd/roadmap.json`: milestone scope gate. Logic intended for unshipped milestones is out-of-scope for this audit; do not flag missing logic that is roadmapped for a later milestone.
- `/CONTEXT.md` (if present): domain vocabulary and entity relationships. Logic findings that conflict with declared domain semantics (e.g. an entity behaving in a way the glossary forbids) should be raised; logic findings that disagree with the glossary on naming alone are documentation issues, not logic defects.

### **Evaluation Methodology Overview**

This framework provides a systematic approach to evaluating code logic and control flow with objective scoring, prioritization, and actionable improvement plans.

**Scoring System**: Each category uses a 5-point scale:

- **5 - Excellent**: Best practices followed, no improvements needed
- **4 - Good**: Minor improvements possible, low priority
- **3 - Acceptable**: Some issues present, medium priority
- **2 - Needs Improvement**: Significant issues, high priority
- **1 - Poor**: Critical issues, immediate attention required

**Scoring**: Use the /5 weighted system defined below. For /100 conversion: multiply the weighted total by 20 (e.g., 4.5/5 = 90/100).

**Overall Logic Quality Score**: Weighted average across all categories
**Target Score**: ≥4.0 for production code, ≥3.5 for development code

## **1. Control Flow & Logic (Weight: 25%)**

### **Illogical Flows Assessment**

**Evaluation Questions:**

- Does the code follow a logical sequence that matches the business requirements?
- Are there any unreachable code blocks or dead code paths?
- Do conditional statements make sense in their current context?
- Are there any infinite loops or recursive calls without proper termination conditions?
- Does the error handling flow logically from the potential failure points?
- Does every branch that handles a failed or unjudged read keep it apart from a real empty result? A failed fetch shown as an empty list, an unreadable folder treated as having no files, a failed token refresh treated as signed out, and a check that could not run reported as passed are the same defect: the code after it acts on a state that was never observed.

**Scoring Criteria:**

- **5 - Excellent**: Perfect logical flow, no dead code, clear business logic mapping
- **4 - Good**: Minor logical inconsistencies, mostly clear flow
- **3 - Acceptable**: Some confusing logic, occasional dead code
- **2 - Needs Improvement**: Multiple logical issues, significant dead code
- **1 - Poor**: Illogical flow, extensive dead code, business logic unclear

### **Branching Logic Assessment**

**Evaluation Questions:**

- Are nested if-else statements necessary, or could they be flattened?
- Can complex boolean expressions be simplified or broken down?
- Are there redundant conditions being checked multiple times?
- Could long if-else chains be replaced with early returns, lookup maps, or pattern matching?
- Are nullish-vs-falsy checks correct (`??`/explicit `=== undefined` where `0`/`''`/`false` are valid values, not `||` or truthiness that swallows them)?
- Are discriminated-union switches exhaustive (with a `never` default that fails on unhandled variants)?

**Scoring Criteria:**

- **5 - Excellent**: Optimal branching, clear conditions, no redundancy
- **4 - Good**: Minor nesting issues, mostly clear conditions
- **3 - Acceptable**: Some complex branching, occasional redundancy
- **2 - Needs Improvement**: Excessive nesting, complex conditions
- **1 - Poor**: Deep nesting, unreadable conditions, extensive redundancy

**Category Score Calculation**: Average of Illogical Flows + Branching Logic scores

## **2. Complexity Reduction (Weight: 20%)**

> **Detailed Metrics**: See [COMPLICATION.md](./COMPLICATION.md) for comprehensive complexity analysis including cyclomatic complexity thresholds, function length limits, parameter count guidelines, and nesting depth standards.

**Deduplication**: Complexity-only findings should be deferred to the COMPLICATION audit. Do not duplicate complexity findings here. If a finding has both logic and complexity dimensions, classify it under the logic category and note the complexity aspect.

### **Quick Complexity Assessment**

**Evaluation Questions:**

- Is this the simplest solution that meets the requirements?
- Are there overly complex algorithms where simpler ones would suffice?
- Does each function have a single, clear responsibility?

**Scoring Criteria:**

- **5 - Excellent**: Optimal simplicity, appropriate algorithms, clear responsibilities
- **4 - Good**: Minor complexity issues, mostly appropriate solutions
- **3 - Acceptable**: Some over-engineering, occasional complex solutions
- **2 - Needs Improvement**: Significant over-complexity, multiple responsibilities per function
- **1 - Poor**: Extensive over-engineering, unclear responsibilities throughout

**Category Score Calculation**: Use COMPLICATION.md metrics for objective scoring

## **Workarounds & Technical Debt (Weight: 15%)**

**Unnecessary Workarounds:**

- Are there hacks or workarounds that are no longer needed?
- Is the code working around limitations that have since been resolved?
- Are there temporary fixes that became permanent?
- Could modern language features replace older workaround patterns?
- Are there compatibility shims for versions no longer supported?

**Code Smells:**

- Are there magic numbers or hardcoded values that should be constants?
- Is there duplicated code that could be extracted into reusable functions?
- Are there long parameter lists that could be objects?
- Is there primitive obsession (using primitives instead of domain objects)?

## **Efficiency & Performance (Weight: 20%)**

**Unnecessary Steps:**

- Are there redundant operations or calculations?
- Is data being processed multiple times when once would suffice?
- Are there unnecessary database queries or API calls?
- Could operations be batched instead of performed individually?
- Are there expensive operations inside loops that could be moved outside?

**Resource Usage:**

- Are resources (files, connections, memory) properly managed and released?
- Is there unnecessary memory allocation or object creation?
- Could lazy loading be used instead of eager loading?
- Are there more efficient data structures for the use case?

## **Data Flow & State Management (Weight: 10%)**

**Data Handling:**

- Is data being transformed more times than necessary?
- Are there unnecessary data conversions or serialization steps?
- Could data be processed in streams instead of loading everything into memory?
- Are there redundant data validations?

**State Management:**

- Is state being managed at the appropriate level?
- Are there unnecessary global variables or shared state?
- Could immutable data structures simplify the logic?
- Is state being synchronized unnecessarily?
- After a write, is every cached copy of what it changed cleared or refreshed, on the server as well as in the client? A cached listing that outlives the write that changed it shows the old state until something else happens to clear it.

## **Dependencies & Architecture (Weight: 5%)**

**Dependency Management:**

- Are all imported libraries/modules actually being used?
- Could lighter-weight alternatives replace heavy dependencies?
- Are there circular dependencies that could be eliminated?
- Could dependency injection simplify testing and maintenance?

**Architecture Patterns:**

- Is the chosen architectural pattern appropriate for the problem size?
- Are there unnecessary layers of abstraction?
- Could simpler patterns achieve the same goals?
- Is the separation of concerns clear and logical?

## **Maintainability & Readability (Weight: 3%)**

**Code Clarity:**

- Is the code self-documenting, or does it need extensive comments to understand?
- Are variable and function names descriptive and consistent?
- Could complex expressions be broken down with intermediate variables?
- Is the code structure intuitive to follow?

**Documentation & Comments:**

- Are there outdated comments that no longer match the code?
- Could the code be made clearer instead of adding comments?
- Are there missing comments for complex business logic?
- Do comments explain "why" rather than just "what"?

## **Testing & Debugging (Weight: 2%)**

> **Unit tests depend on the target**: Spernakit and its derived apps deliberately have no unit-test framework (no vitest/jest/@testing-library). For those targets, "testability" means structuring code for verification via `bun run smoke:qc`, crawltest, and integration scripts, and the absence of unit tests is not a logic defect. This exemption does not extend to other targets. aidd runs `bun:test` unit tests, so when auditing aidd, or any target that has a unit-test framework, missing or vacuous unit coverage of critical logic is in scope. Read the target's package scripts to see which case applies.

**Testability:**

- Is the code structured in a way that makes it easy to test?
- Are there unnecessary dependencies that make testing difficult?
- Could pure functions replace stateful operations?
- Are there hidden dependencies that make testing complex?

**Error Handling:**

- Is error handling consistent throughout the codebase?
- Are errors being caught at the appropriate level?
- Could error handling be simplified or standardized?
- Are there bare `catch {}` blocks that silently swallow **unexpected** parse/decrypt/schema/IO failures without logging? (A commented best-effort broadcast/notify path that intentionally ignores a peer-send failure is not a finding.)
- Do catch blocks use `logger.warn` or `logger.error` to capture unexpected failures with context?
- Are there floating (un-awaited) promises or missing `.catch()` on fire-and-forget async work? Async calls must be awaited or have an explicit `.catch()`/best-effort wrapper that logs; fire-and-forget work must be intentional and documented.

## **Modern Best Practices**

**Language Features:**

- Could modern language features replace verbose older patterns?
- Are there built-in functions that could replace custom implementations?
- Could functional programming concepts simplify the logic?
- Are there standard library solutions for custom implementations?
- **React 19**: `use()` reads a context or a promise and, unlike `useContext`, may be called inside a condition or a loop. Plain `useContext` is not a defect. `use()` cannot be called inside a `try`/`catch` block; a rejected promise goes to an error boundary.
- **React 19, `use(promise)` stability**: Are promises passed to `use()` stable across renders (cached, or created outside render / via a query layer)? A promise re-created inline on every render causes the component to re-suspend in a loop: a real control-flow defect, not just a perf issue.
- **React Compiler**: Where the target runs React Compiler, is manual `useMemo`, `useCallback`, or `React.memo` avoided? (The compiler handles memoization; manual memoization only with profiling evidence, and in a gated target only in a file that opts out with the `'use no memo'` directive.) A target without the compiler memoizes by hand as needed, and that is no finding.
- **`useEffect` cleanup & dependencies**: Do effects that open subscriptions, intervals, WebSocket handlers, or timers return a cleanup that tears them down? Are dependency arrays correct (no stale closures over changing values, no unstable deps forcing re-runs)? Missing cleanup on a long-lived subscription is a logic/leak defect, not a style nit.
- **ESM**: Are ES Modules (`import`/`export`) used consistently with named exports? No `require`, `module.exports`, or `export default`, **except** the sanctioned `React.lazy()` shim `lazy(() => import('./C').then((m) => ({ default: m.Component })))`, where the `default:` key adapts a named export and is not a violation.

**Security & Safety:**

- Are there unnecessary security checks or validations?
- Could type safety eliminate runtime checks?
- Are concurrent state transitions (run/session lifecycle, heartbeat, reconciliation) guarded against interleaving? Terminal-status writes must go through a single idempotent path, not parallel writers.
- Are there other potential race conditions or concurrency issues in shared/async state?
- Before code stops, deletes or reuses something it found by an identifier the system can hand out again (a process id, a port; a file path or a row id only where something else can replace what is there between the look and the act), does it prove the thing is still the one it meant? An ordinary delete by path or by id is no finding. A process id read from a file may belong to another program by the time it is used; stopping by it alone is a logic defect.
- Are retried requests idempotent? The `apiClient` retries 429 and 5xx (500, 502, 503, 504) with exponential backoff, at most twice, honoring `Retry-After` (GET by default, opt-in for mutations); any mutation that opts into retry must be safe to apply more than once (idempotency key, upsert semantics, or natural idempotence); a retried non-idempotent POST is a logic defect.
- Is input validation happening at the right boundaries?

## Spernakit Applicability

This audit is designed to be stack-agnostic, but the following notes adapt its generic rules to the
current **Spernakit v3** stack (React 19 + Vite 8 + Elysia + Drizzle ORM + TanStack Query + Zustand +
Bun). Read the live manifests before scoring; do not infer a release or runtime baseline from this
summary.

| Generic Rule                         | Spernakit Status | Spernakit Equivalent / Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Switch statements vs if-else         | Adapt            | Prefer early returns and lookup maps over `switch`. Elysia route groups and React component guards favor return-early patterns.                                                                                                                                                                                                                                                                                                                                                                                                          |
| Manual memoization                   | N/A              | React Compiler (`babel-plugin-react-compiler`) handles memoization automatically, and a gate step (`check:feature-integration`) fails a file that uses `useMemo`/`useCallback`/`memo` without a file-level `'use no memo'` directive. An opt-out file needs its reason (profiling evidence, or a library the compiler cannot handle). Targets without the compiler or the gate are not held to this.                                                                                                                                     |
| `useContext` for context consumption | Adapt            | React 19 adds `use()`, which may be called conditionally; `useContext` stays valid and is not a finding. The template keeps state in Zustand and TanStack Query, so it reads almost no context.                                                                                                                                                                                                                                                                                                                                          |
| Module system                        | Directly applies | ES Modules exclusively (`"type": "module"`). Named exports only: no `export default`, **except** the `React.lazy()` interop shim `lazy(() => import('./C').then((m) => ({ default: m.Component })))`, where `default:` adapts a named export. A service's public entry is its root-level `xxxService.ts` facade; a new service subdirectory must not add an `index.ts` barrel.                                                                                                                                                           |
| Error handling                       | Adapt            | Backend uses `pino` (`logger.warn`/`logger.error`) with structured context. Bare `catch {}` is only acceptable when documented as best-effort.                                                                                                                                                                                                                                                                                                                                                                                           |
| State management                     | Adapt            | Server state → TanStack Query. Client state → Zustand. Never React Context for state.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Cache consistency                    | Conditional      | Only for apps with workspace/tenant scoping: tenant-scoped TanStack Query keys must include the active-tenant id; global/admin queries appropriately omit it. Apps with no workspace/tenant concept are exempt.                                                                                                                                                                                                                                                                                                                          |
| Database transactions                | Directly applies | Multi-step mutations must be atomic: via `db.transaction()` in standard Spernakit deployments; via the worker command layer (`db/commands.ts`) where the DB runs in a Bun worker, never raw `db.transaction()` across the worker boundary. Where the app keeps both schema sets, SQLite (`schema/`) and PostgreSQL (`schema-pg/`) definitions must remain structurally consistent (`check:schema-parity`). In the template the PostgreSQL set is a mirror only: the runtime refuses the `postgres` dialect, so no logic path runs on it. |
| Testing philosophy                   | Adapt            | Spernakit and derived apps only: no unit test frameworks (vitest, jest, etc.); verification is via `bun run smoke:qc`, crawltest, and integration scripts. Not a global rule: aidd runs `bun:test` unit tests.                                                                                                                                                                                                                                                                                                                           |
| Package manager                      | Directly applies | Bun (`bun`/`bunx`). No `npm` or `npx` in scripts or documentation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Audit Checklist

### Critical Checks 🚨

- [ ] No unreachable code blocks or infinite loops without termination
- [ ] All error handling flows logically from potential failure points
- [ ] No critical control flow issues blocking development (Score <2.0)
- [ ] Business logic clearly maps to code implementation

### High Priority Checks ⚠️

- [ ] Branching logic optimally structured (no excessive nesting >3 levels)
- [ ] Functions follow single responsibility principle
- [ ] No redundant conditions or duplicate boolean expressions
- [ ] Complex algorithms have appropriate complexity for requirements
- [ ] No floating promises: async calls are awaited or have an explicit `.catch()`/best-effort wrapper that logs; fire-and-forget work is intentional and documented
- [ ] Concurrent state transitions (run/session lifecycle, heartbeat, reconciliation) are guarded against interleaving; terminal-status writes go through a single idempotent path, not parallel writers
- [ ] _(Apps with workspace/tenant scoping only)_ Tenant-scoped TanStack Query keys include the active-tenant id
- [ ] Runtime JSON parse failures handled at the appropriate local or caller boundary; reject invalid input when required rather than inventing a permissive fallback
- [ ] No bare `catch {}` that swallows **unexpected** parse/decrypt/schema/IO failures without logging; a commented best-effort broadcast/notify path that intentionally ignores a peer-send failure is not a finding
- [ ] A failed or unjudged read is never shown or acted on as an empty, zero, absent or signed-out result
- [ ] Code that stops, deletes or reuses something found by a reusable identifier (process id, port; a path or row id only where something else can take its place meanwhile) first proves it is still the same thing
- [ ] Retried mutations are idempotent: any request that opts into `apiClient` retry/backoff (429 and 5xx) is safe to apply more than once (idempotency key, upsert, or natural idempotence)

### Medium Priority Checks 📋

- [ ] Code smells addressed (magic numbers, hardcoded values)
- [ ] Resources properly managed and released
- [ ] State management at appropriate level
- [ ] Dependencies used efficiently (no unused imports)
- [ ] No unbounded Promise.all/map without throttling for large arrays
- [ ] Division operations have zero-guards where divisor could be 0
- [ ] Multi-step mutations are atomic: `db.transaction()` in standard deployments, or the worker command layer (`db/commands.ts`) where the DB runs in a Bun worker (never raw `db.transaction()` across the worker boundary)
- [ ] Nullish-vs-falsy checks are correct (`??`/explicit `=== undefined` where `0`/`''`/`false` are valid values) and discriminated-union switches are exhaustive (`never` default)
- [ ] _(Targets running React Compiler only)_ No manual `useMemo`, `useCallback`, or `React.memo` outside a file that opts out with `'use no memo'` and states why
- [ ] Every cached copy of written data is cleared or refreshed after the write, server-side caches included
- [ ] Promises passed to `use()` are stable across renders (not re-created inline every render); no re-suspend loop
- [ ] `useEffect` hooks that open subscriptions/intervals/WebSocket handlers/timers return a cleanup, and dependency arrays are correct (no stale closures, no unstable deps forcing re-runs)
- [ ] _(Only when the app keeps both schema sets: `schema/` and `schema-pg/` present)_ Multi-dialect schema definitions (SQLite/PostgreSQL) remain structurally consistent for logic-dependent columns, indexes, and constraints

### Low Priority Checks 💡

- [ ] Code self-documenting with clear variable names
- [ ] Comments explain "why" not just "what"
- [ ] Modern language features used appropriately
- [ ] Test coverage adequate for critical paths
- [ ] LIKE pattern inputs escaped to prevent wildcard injection
- [ ] All modules use ES Modules (`import`/`export`) with named exports exclusively: no `require`, `module.exports`, or `export default` (the `React.lazy()` `default:` interop shim is exempt)

## **Prioritization Methodology**

### **Issue Priority Matrix**

| Score Range | Priority Level   | Action Timeline           | Business Impact                  |
| ----------- | ---------------- | ------------------------- | -------------------------------- |
| **1.0-1.9** | 🚨 **CRITICAL**  | Immediate (1-3 days)      | High risk, blocks development    |
| **2.0-2.9** | ⚠️ **HIGH**      | Next sprint (1-2 weeks)   | Significant technical debt       |
| **3.0-3.9** | 📋 **MEDIUM**    | Next quarter (1-3 months) | Moderate improvement opportunity |
| **4.0-4.9** | 📝 **LOW**       | Backlog (3+ months)       | Minor optimization               |
| **5.0**     | ✅ **EXCELLENT** | No action needed          | Best practices followed          |

### **Weighted Category Priorities**

1. **Control Flow & Logic (25%)** - Core functionality correctness
2. **Efficiency & Performance (20%)** - User experience impact
3. **Complexity Reduction (20%)** - Maintainability and development speed (see [COMPLICATION.md](./COMPLICATION.md) for detailed metrics)
4. **Workarounds & Technical Debt (15%)** - Long-term code health
5. **Data Flow & State Management (10%)** - System reliability
6. **Dependencies & Architecture (5%)** - System scalability
7. **Maintainability & Readability (3%)** - Team productivity
8. **Testing & Debugging (2%)** - Quality assurance

### **Overall Logic Quality Calculation**

```
Overall Score = (Control Flow × 0.25) + (Efficiency × 0.20) + (Complexity × 0.20) +
                (Technical Debt × 0.15) + (Data Flow × 0.10) + (Architecture × 0.05) +
                (Maintainability × 0.03) + (Testing × 0.02)
```

## **Action Planning Templates**

### **Critical Issues Action Plan (Score 1.0-1.9)**

```markdown
## CRITICAL Logic Issue

**File/Function**: [Location]
**Category**: [Control Flow/Complexity/etc.]
**Current Score**: [1.0-1.9]
**Target Score**: [≥3.0]

### Issue Description

[Specific problem identified]

### Business Impact

- **Risk**: [Development blocking/Performance/Security]
- **Affected Users**: [Number/Percentage]
- **Estimated Cost**: [Development time/Performance impact]

### Action Items

- [ ] **Immediate (Day 1)**: [Critical fix]
- [ ] **Short-term (Days 2-3)**: [Stabilization]
- [ ] **Validation**: [Testing/Review requirements]

### Success Criteria

- [ ] Score improves to ≥3.0
- [ ] No functional regressions
- [ ] Performance impact resolved

### Assigned To\*\*: [Developer]

**Due Date**: [Within 3 days]
```

### **High Priority Action Plan (Score 2.0-2.9)**

```markdown
## HIGH Priority Logic Improvement

**File/Function**: [Location]
**Category**: [Category name]
**Current Score**: [2.0-2.9]
**Target Score**: [≥4.0]

### Improvement Opportunity

[Description of issues and potential improvements]

### Implementation Plan

- [ ] **Week 1**: [Analysis and design]
- [ ] **Week 2**: [Implementation and testing]
- [ ] **Validation**: [Code review and testing]

### Expected Benefits

- **Maintainability**: [Improvement description]
- **Performance**: [Expected gains]
- **Developer Experience**: [Productivity improvements]

### Resource Requirements

- **Developer Time**: [Hours/Days]
- **Testing Effort**: [Hours]
- **Review Requirements**: [Team members needed]
```

### **Continuous Improvement Tracking**

```markdown
## Logic Quality Metrics Dashboard

| Category       | Current Score | Target Score | Trend     | Last Updated |
| -------------- | ------------- | ------------ | --------- | ------------ |
| Control Flow   | [Score]       | ≥4.0         | [↑↓→]     | [Date]       |
| Complexity     | [Score]       | ≥4.0         | [↑↓→]     | [Date]       |
| Efficiency     | [Score]       | ≥4.0         | [↑↓→]     | [Date]       |
| Technical Debt | [Score]       | ≥4.0         | [↑↓→]     | [Date]       |
| **Overall**    | **[Score]**   | **≥4.0**     | **[↑↓→]** | **[Date]**   |

### Monthly Review Actions

- [ ] Identify lowest-scoring categories
- [ ] Plan improvement initiatives
- [ ] Update team training priorities
- [ ] Review and adjust scoring criteria
```

These evaluation frameworks should be applied systematically during code reviews to identify areas for simplification and improvement with clear priorities and actionable plans.

## Deliverables & Success Criteria

### Deliverables

1. **Scored audit report** using the report template below, with category scores, weighted overall score, and prioritized findings.
2. **Prioritized findings list** with file/line references, severity classifications, and recommended remediation steps.
3. **Action plans** for Critical and High findings, including owners, timelines, and success criteria.
4. **Coverage notes** documenting which checklist items were investigated and produced no findings (for transparency).

### Success Criteria

- [ ] Overall Logic Quality Score ≥4.0 for production code, ≥3.5 for development code.
- [ ] Zero Critical issues remain unassigned.
- [ ] All High priority issues have assigned owners and due dates.
- [ ] No bare `catch {}` that swallows unexpected parse/decrypt/schema/IO failures without logging (commented best-effort broadcast/notify paths are exempt).
- [ ] No floating promises or unguarded fire-and-forget async work.
- [ ] _(Apps with workspace/tenant scoping only)_ All tenant-scoped TanStack Query keys include the active-tenant id.
- [ ] All multi-step database mutations are atomic (`db.transaction()`, or the worker command layer where the DB runs in a Bun worker).
- [ ] Confirmed findings land as feature records (`.aidd/features/audit-logic-*/feature.json`), not only as report prose.
- [ ] Acceptance follows the commit-review boundary: the commits that carry a remediation are reviewed before they are eligible to push, and the project owner accepts the work. The audit report does not sign off its own remediation.

## Report Template

```markdown
# Control Flow & Logic Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Logic Quality Score**: [Score]/5.0
**Target Score**: ≥4.0
**Critical Issues Found**: [Number]
**High Priority Issues Found**: [Number]

### Category Scores

| Category                 | Score     | Weight   | Weighted Score |
| ------------------------ | --------- | -------- | -------------- |
| Control Flow & Logic     | [X]/5     | 25%      | [Score]        |
| Efficiency & Performance | [X]/5     | 20%      | [Score]        |
| Complexity Reduction     | [X]/5     | 20%      | [Score]        |
| Technical Debt           | [X]/5     | 15%      | [Score]        |
| Data Flow & State        | [X]/5     | 10%      | [Score]        |
| Architecture             | [X]/5     | 5%       | [Score]        |
| Maintainability          | [X]/5     | 3%       | [Score]        |
| Testing                  | [X]/5     | 2%       | [Score]        |
| **Overall**              | **[X]/5** | **100%** | **[Score]**    |

### Key Findings

- [Summary of major findings]

## Detailed Findings

### Critical Issues 🚨 (Score 1.0-1.9)

| Issue | Location    | Category   | Score   | Impact   | Timeline |
| ----- | ----------- | ---------- | ------- | -------- | -------- |
| [ID]  | [File:Line] | [Category] | [Score] | [Impact] | 1-3 days |

### High Priority Issues ⚠️ (Score 2.0-2.9)

| Issue | Location    | Category   | Score   | Impact   | Timeline  |
| ----- | ----------- | ---------- | ------- | -------- | --------- |
| [ID]  | [File:Line] | [Category] | [Score] | [Impact] | 1-2 weeks |

### Medium Priority Issues 📋 (Score 3.0-3.9)

| Issue | Location    | Category   | Score   | Impact   | Timeline   |
| ----- | ----------- | ---------- | ------- | -------- | ---------- |
| [ID]  | [File:Line] | [Category] | [Score] | [Impact] | 1-3 months |

## Recommendations

### Immediate Actions (0-7 days)

1. [Address critical control flow issues]

### Short-term Actions (1-4 weeks)

1. [Improve high-priority areas]

### Long-term Actions (1-3 months)

1. [Establish ongoing quality monitoring]

---

**Auditor**: [Name]
**Date**: [Date]
**Next Review**: [Date + 3 months]
```
