---
title: 'Code Quality, Organization, and Standards Audit'
last_updated: '2026-12-26'
version: '2.6'
category: 'Core Quality'
priority: 'High'
estimated_time: '15-30 min'
frequency: 'Monthly'
lifecycle: 'development'
consolidates: 'ORDER.md, COMPARISON.md, LINT.md, COMMENT.md, FILE.md'
---

# Code Quality Audit Framework

> **Consolidated Audit**: This audit consolidates ORDER, COMPARISON, LINT, COMMENT, and FILE audits into a single comprehensive code quality assessment.
>
> **Source audit scopes**:
>
> - **ORDER**: Ordering rules for objects, arrays, imports, attributes, and when _not_ to sort to keep diffs clean.
> - **COMPARISON**: Diff and PR review hygiene, minimizing noise and making structural changes easy to understand.
> - **LINT**: Lint configuration, `perfectionist` sorting enforcement, and quality gates for builds.
> - **COMMENT**: Comment and documentation standards, focusing on explaining "why" instead of restating code.
> - **FILE**: File-by-file in-use checks, naming/location rules, and file-structure compliance.

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md) - read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Executive Summary

**Critical Code Quality Priorities**

- **Consistent Ordering**: 100% compliance with alphabetical ordering for non-functional sequences
- **Lint Compliance**: Zero linting errors, `--max-warnings 0` enforcement
- **Comment Quality**: High-quality documentation explaining "why" not "what"
- **File Organization**: Clear structure, proper naming, and appropriate permissions
- **Code Comparison**: Minimal diff noise, predictable structure

**Essential Standards (Required)**

- **Alphabetical Ordering**: All non-functional key-value pairs, arrays, imports sorted (enforced by plugins where one covers the file; see [Required Tools](#required-tools))
- **ESLint Enforcement**: `perfectionist` sorting rules enabled, builds fail on violations
- **Documentation Coverage**: Non-obvious public APIs and security/business-logic documented, complex logic explained
- **Professional Quality**: All code and comments maintain professional standards
- **File Structure**: Consistent organization, proper naming conventions, no unused code

**Quality Requirements**

- **Quality Gate**: The gate the target's own rules require for the change passes before merge. In Spernakit that is `bun run smoke:qc:fast` during implementation, and the full `bun run smoke:qc` (typecheck, lint, bundle build, format check, and more) for a public release or a change to the gate pipeline
- **Diff Cleanliness**: Changes are easy to review, minimal noise
- **Maintainability**: Code is self-documenting with strategic comments
- **Consistency**: Uniform patterns across entire codebase

## Table of Contents

1. [Pre-Audit Setup](#pre-audit-setup)
2. [Quality Gate](#quality-gate)
3. [Code Ordering Standards](#code-ordering-standards)
4. [Linting and Formatting](#linting-and-formatting)
5. [Comment Quality Assessment](#comment-quality-assessment)
6. [File Organization](#file-organization)
7. [Audit Checklist](#audit-checklist)
8. [Report Template](#report-template)
9. [Deliverables](#deliverables)

## Pre-Audit Setup

### Required Tools

- ESLint with `eslint-plugin-perfectionist` sorting rules and `eslint-plugin-unused-imports` enabled
- Prettier with `prettier-plugin-sort-json`, `prettier-plugin-organize-attributes`, and `prettier-plugin-tailwindcss`. Know what each one covers before crediting it: `sort-json` sorts JSON files but never `package.json`, `package-lock.json` or `composer.json`; `organize-attributes` sorts HTML, Vue and Angular templates, not JSX; `tailwindcss` orders utility classes. JSX props are sorted by ESLint's `perfectionist/sort-jsx-props`. Nothing sorts `package.json` or YAML, so check those by reading
- TypeScript compiler for type checking
- `knip` for dead-code / unused-export detection (`bun run check:dead-code`)
- `check:max-lines` for the 300-line-per-file modularity gate (`bun run check:max-lines`, part of `smoke:qc`), unless the project waives the limit (see [File Size and Modularity](#file-size-and-modularity))
- Git for diff analysis

> **Test framework note**: Discover the target's own tooling. Spernakit uses crawltest and standalone test scripts; aidd and Summon use bun:test. Do not infer an absent unit suite from the template. Test adequacy belongs to TESTING; this audit checks code-quality enforcement.

### Verification Commands

```bash
# Primary quality gate (check-only aggregate — see Quality Gate section). Use a matching earlier
# result where one exists. The full `smoke:qc` is for the cases the target's own rules name.
bun run smoke:qc:fast

# Audit mode reports lint/format drift; it does not run qc:fix, lint:fix or format writes.

# Individual checks. smoke:qc covers them, though its build step may be narrower than `build`
# (`build:bundle` in Spernakit, `build:frontend` in aidd; `typecheck` covers the types)
bun run lint            # ESLint with --max-warnings 0
bun run format:check    # Prettier check (does NOT write; use `bun run format` to write)
bun run typecheck       # TypeScript compilation
bun run build           # Production build validation
```

## Quality Gate

Read the target's `smoke:qc` implementation and local commit rules. An audit records a failing
baseline and reports confirmed defects; it does not run repair commands or create commits.
Commands named `check` may still build artifacts or start children, so apply the execution
boundary in AUDIT_METHODOLOGY before running them. Existing gate evidence supports only the
inputs and enforcement it actually covers; inspect the configuration before relying on a pass.

**`smoke:qc` pipeline (canonical source - do not re-transcribe here):** Read the authoritative,
ordered step list from the target repository's live smoke implementation. Spernakit and aidd both run
smokestack's delivered runner, `scripts/smokestack/smokestack.ts`, over the `qc` steps in
`scripts/smokestack/smokestack.json` (`bun run smoke:qc -- --list` prints them and runs nothing).
Spernakit's `scripts/smoke.json` is the source of its runbook and of the other smoke modes; its `qc`
list is not what `smoke:qc` runs and can lack steps. For a derived app, read what its `smoke:qc`
script starts. Never infer the active gate from a frozen
count or a prose summary. Compare the live steps to CI/package scripts and verify that each claimed
check is reachable.

**Code-quality-relevant gate steps this audit covers** (verify each is configured and passing):

- `lint` - ESLint with `--max-warnings 0`; runs `eslint-plugin-perfectionist` (ordering) and `eslint-plugin-unused-imports` (import hygiene). See [Linting and Formatting](#linting-and-formatting).
- `check:max-lines` - 300-line-per-file modularity gate. See [File Size and Modularity](#file-size-and-modularity).
- `check:function-size` (Spernakit, aidd and the derived apps that have it) - a ratchet on the number of functions over complexity 7 or 40 lines. [COMPLICATION](./COMPLICATION.md) owns what it measures; do not file function size here.
- `check:process-env` (Spernakit and derived apps; aidd has no such gate) - only `backend/src/config/configSecrets.ts` (secret overrides) and `backend/src/config/configLogger.ts` (`NODE_ENV`) may read the environment (JSON-only config). It matches the spellings `process.env`, `process['env']` and `Bun.env` under `backend/src`, `frontend/src` and `shared/src`; search separately for `env` imported from `node:process`, which it does not match.
- `typecheck`, the build step, `format:check` - type, build, and Prettier (ordering plugins) enforcement.

> **Auditor guidance**: A passing gate supports the checks it actually enforces. It does not prove those checks are configured faithfully or apply template-specific process-env rules to another target. Inspect the target's configuration, then spend manual effort on comment quality, non-obvious logic, file organization and dead code.

## Code Ordering Standards

### The Principle of Order

> **Core Rule**: If the order of a set of items does not affect program logic, that set should be sorted alphabetically.

This single rule, when applied consistently, makes our codebase predictable, scannable, and significantly easier to maintain.

### 1. Key-Value Pairs (Objects, Configuration)

**Rule**: Any collection of key-value pairs where order is not functional must be sorted alphabetically by key.

**Applications**:

- JSON files (`package.json`, `tsconfig.json`, `.prettierrc`)
- YAML files (`docker-compose.yml`)
- JavaScript/TypeScript objects (config, lookup maps, style definitions)
- Dependencies in `package.json`
- Scripts in `package.json`

**The "Pinning" Exception**:
For critical files like `package.json`, pin the most important identifying keys to the top:

1. `name` (Pinned)
2. `version` (Pinned)
3. `private` (Pinned, if applicable)
4. _(...all other keys sorted alphabetically...)_

No formatter or lint rule checks this order in `package.json` or in YAML, so a green gate says nothing about it. An unsorted key there is a **Low** finding at most.

✅ **Good Example**:

```typescript
const config = {
	apiTimeout: 5000,
	enableCache: true,
	maxRetries: 3,
	retryDelay: 1000,
};
```

❌ **Bad Example**:

```typescript
const config = {
	maxRetries: 3,
	apiTimeout: 5000,
	retryDelay: 1000,
	enableCache: true,
};
```

### 2. Lists and Arrays

**Rule**: Any list or array where sequence is not functional must be sorted.

**Applications**:

- Configuration arrays (`ignores` in `eslint.config.js`)
- Constant arrays (`const ALLOWED_ROLES = ['admin', 'editor', 'viewer']`)
- Package keywords/workspaces

✅ **Good Example**:

```javascript
{
  ignores: [
    '**/dist/**',
    '**/node_modules/**',
    'artifacts/**',
    'coverage/**',
  ],
}
```

### 3. Imports and Exports

**Rule**: Module imports and named exports should be sorted alphabetically within groups.

**Best Practice**: Group imports by type (external, internal, assets), then sort within each group.

✅ **Good Example**:

```javascript
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';

import { UserRow } from './UserRow';
```

### 4. Attributes and Properties

**Rule**: Attributes in markup should be sorted consistently. Tailwind utility classes are ordered by `prettier-plugin-tailwindcss`.

**Applications**:

- JSX props (sorted by ESLint's `perfectionist/sort-jsx-props`)
- HTML attributes (sorted by `prettier-plugin-organize-attributes`)
- Tailwind utility class ordering (sorted by Prettier plugin)

> **Note**: Raw CSS/SCSS property sorting is less relevant in Spernakit projects that use Tailwind CSS utility classes exclusively. When raw CSS is used, sort properties alphabetically.

### CRITICAL: When NOT to Sort

**DO NOT SORT**:

- Middleware & plugin chains (execution order matters)
- Function arguments/parameters (signature order matters)
- CSS cascade layers (specificity matters)
- Array/tuple destructuring (position matters)
- Database schema fields (migration safety)
- Anything where sequence dictates logic

## Linting and Formatting

### ESLint Enforcement

**MANDATORY RULES**:

- `eslint-plugin-perfectionist` sorting rules are REQUIRED (`perfectionist/sort-objects`, `perfectionist/sort-interfaces`, `perfectionist/sort-object-types`, `perfectionist/sort-imports`, and `perfectionist/sort-jsx-props` where there is JSX)
- CI and local scripts MUST run with `--max-warnings 0`. A rule set to `warn` therefore fails the lint step too; severity in the config does not tell you what blocks
- ESLint uses the config nearest to each file. Where a workspace has its own `eslint.config.js` (Spernakit's `frontend/`), a rule in the root config does not reach it, so read both
- Violations fail builds; fix ordering rather than suppressing rules

### Scope

- Applies to JS/TS objects, JSON/YAML, dependency maps, scripts objects
- Tests, mocks and response objects follow the target's lint config. aidd turns the object, interface, object-type, union and import sorting rules off for `test/**`; do not report unsorted fixtures there

### Function Return Type Standards

**Rule** (High): Exported / module-boundary functions should have explicit return type annotations. In Spernakit and aidd the rule `@typescript-eslint/explicit-function-return-type` applies only to `backend/src/constants/`, `backend/src/services/` and `backend/src/utils/`. It is set to `warn` there, which `--max-warnings 0` turns into a failure, with `allowExpressions`, `allowTypedFunctionExpressions`, `allowHigherOrderFunctions`, and `allowDirectConstAssertionInArrowFunctions` all `true`. Outside those folders nothing enforces it, so judge by the module boundary. Do **not** flag inline expressions, typed function expressions, higher-order function returns, or `as const` arrow returns - these are intentionally allowed. Do **not** flag React components, or an Elysia app, route group or route aggregator whose inferred type its consumers rely on (Spernakit forbids widening those types).

✅ **Good Example**:

```typescript
interface User {
	id: string;
	name: string;
	email: string;
}

async function getUser(userId: string): Promise<User | null> {
	return await db.users.findById(userId);
}
```

❌ **Bad Example**:

```typescript
// Missing return type annotation
async function getUser(userId: string) {
	return await db.users.findById(userId);
}
```

### Validation Schemas

**Rule**: Sort keys alphabetically at every object shape level.

✅ **Good Example (TypeBox via Elysia)**:

```typescript
import { t } from 'elysia';

const createUserBody = t.Object({
	email: t.String({ format: 'email' }),
	password: t.String({ minLength: 8 }),
	role: t.Optional(t.Union([t.Literal('ADMIN'), t.Literal('OPERATOR'), t.Literal('VIEWER')])),
	username: t.String({ minLength: 3 }),
});

// Used in Elysia route definition:
app.post('/users', ({ body }) => createUser(body), {
	body: createUserBody,
});
```

## Comment Quality Assessment

### Comment Quality Standards

**Core Principle**: Comments should explain "why" not "what". Code should be self-documenting; comments provide context.

### ✅ High-Quality Comments

```typescript
/**
 * Calculates progressive tax using bracket system to avoid
 * floating-point precision issues with large income amounts.
 *
 * @param income - Annual income in dollars
 * @param taxYear - Tax year for bracket lookup (defaults to current)
 * @returns Tax amount owed, rounded to nearest cent
 */
export function calculateProgressiveTax(income: number, taxYear?: number): number {
	// Use bracket-by-bracket calculation to maintain precision
	// rather than percentage-based calculation which can compound errors
	let totalTax = 0;
	let remainingIncome = income;

	for (const bracket of getTaxBrackets(taxYear)) {
		const taxableInBracket = Math.min(remainingIncome, bracket.maxIncome - bracket.minIncome);
		totalTax += taxableInBracket * bracket.rate;
		remainingIncome -= taxableInBracket;
		if (remainingIncome <= 0) break;
	}

	return Math.round(totalTax * 100) / 100; // Round to nearest cent
}
```

### ❌ Poor Quality Comments

```typescript
// NEVER: Obvious or redundant comments
i = i + 1; // increment i
const user = getUser(); // get user

// NEVER: Misleading or outdated comments
// This function returns a string (actually returns number)
function calculateAge(): number {
	/* ... */
}

// NEVER: Vague TODO comments without ownership
// TODO: Fix this later
// FIXME: This doesn't work

// NEVER: Commented-out code without explanation
// const oldFunction = () => { return "deprecated"; };

// NEVER: Unprofessional language
// This is a stupid workaround for the broken API
```

### Comments That State a Fact About Other Code

A comment, JSDoc block or folder README that names a caller, a path, a limit, a count, a default or an order goes stale when that other code changes, and no gate notices. Check each such statement against the code it names, starting with files changed since the last audit: does the caller still call, does the path exist, is the number still the number? Report a false one as misleading, with both locations. Prefer removing the detail over updating it when the reader can see it in the code.

### Documentation Requirements

> **Scope note**: The stack's jsdoc rules (`jsdoc/require-description`, `jsdoc/require-param`, `jsdoc/require-returns`) apply only to `backend/src/constants/`, `backend/src/services/` and `backend/src/utils/`, and check JSDoc blocks that exist; they do not require one. Under `--max-warnings 0` their warnings fail lint. "100% public API documentation" is over-engineered for small self-hosted single-team tools. Scope documentation review to genuinely non-obvious public APIs and security/business-logic code, not every exported symbol.

**High-Priority Documentation**:

- Non-obvious public APIs have comprehensive JSDoc/TSDoc
- Complex business logic is clearly explained
- Security-related code has detailed documentation
- Error handling and edge cases are documented
- All TODO/FIXME comments have clear ownership and timelines

**High Priority Documentation**:

- Complex algorithms have step-by-step explanations
- Business rules and constraints are documented
- Performance optimizations are explained
- Non-obvious code patterns are clarified

## File Organization

### File Structure Standards

**Naming Conventions**:

- Specific patterns for file names, directories, and extensions
- Consistent naming across similar file types
- Clear indication of file purpose from name

**Location/Hierarchy**:

- Files reside in appropriate directories
- Clear separation of concerns
- Logical grouping of related files

**Permissions and Ownership** (informational - Docker/Linux deployment only):

- Appropriate file permissions (e.g., 644 for config, 755 for executables) apply only to Docker/Linux deployment artifacts. POSIX permission bits are meaningless on the Windows development host, so treat any permission observation as **Low/informational**, never a blocking finding.
- Correct ownership for security (deployment context only)

### File Size and Modularity

The `check:max-lines` gate (part of `smoke:qc`) fails when a source file it scans exceeds **300 lines**. This is the canonical file-size / modularity rule for the stack. [REORG](./REORG.md) describes how the gate differs by target and owns proactive splitting of files near the limit; file each oversized file once.

- Run `bun run check:max-lines` to confirm no scanned file is over 300 lines. Read its roots and extensions first: in Spernakit and aidd it covers `.ts`/`.tsx` under the source roots and `scripts`, so a long file elsewhere is not measured.
- Where the gate carries a baseline of files that were already over the limit, a file at or under its recorded size is existing debt, not a new finding.
- Oversized files must be split at land-time, not deferred. Typical decompositions: extract complex route handlers (>30 lines) into named functions co-located in the route file; split a growing flat service into a facade + `services/{name}/` subdirectory (see DEVELOPMENT.md).
- A passing `smoke:qc` already proves compliance - spot-check only when investigating a specific module's structure.

**Owner waiver.** When the target's `.aidd/project.md` records an owner decision that the project carries no file-size limit, this rule does not apply to it: do not report oversized files, and do not report a missing `check:max-lines` script or `smoke:qc` step. Say in the report that the limit is waived and quote the line that waives it. Only an explicit statement in `project.md` counts; a project that merely lacks the gate, or whose gate has been removed without that statement, is still measured against the limit.

### Module Export Conventions

- **Named exports only**: no `export default` in application modules (a single `default` in a `.d.ts` type-declaration file is acceptable). For `React.lazy()`, adapt named exports with `.then((m) => ({ default: m.Component }))`.
- **No CommonJS** (`require` / `module.exports`) in source - ES modules throughout.
- Surface intentional public-API exports that appear unreferenced as exceptions, not violations.

### In-Use Criteria

Files are considered "in-use" if they meet any of:

- Reachable from a real entry point or consumer, including dynamic or configuration-driven loading
- Required by a documented public interface, build, packaging, migration or operator workflow

Recent modification, a tracked file, or inclusion in an artifact does not by itself prove use.
Apply DEAD_CODE's reference tracing and known-positive controls before proposing removal.

### Unused Code (Dead Code, Unused Exports/Imports)

Beyond unused _files_, check for unused _exports_ and _imports_ - the more common real finding and tool-detectable:

- Run `bun run check:dead-code` (`bunx knip`) to surface unused files, exports, and dependencies. Read its output, not only its exit code: Spernakit reports unused exports and types as warnings that do not fail. Exports used only in their own file are not reported at all; [DEAD_CODE](./DEAD_CODE.md) owns those.
- `eslint-plugin-unused-imports` enforces import hygiene: `unused-imports/no-unused-imports` is `error` and `unused-imports/no-unused-vars` is `warn`; both fail lint under `--max-warnings 0`. Spernakit's `frontend/` config uses `@typescript-eslint/no-unused-vars` instead, with the same effect.
- Prefer deleting dead code over commenting it out; surface intentional-but-unreferenced exports (e.g., public API surface) as exceptions rather than violations.

### File Audit Process

For each file:

1. **Check In-Use Status**: Verify recent activity, dependencies, VCS status
2. **Check Naming Compliance**: Validate against naming conventions
3. **Check Location**: Verify proper directory placement
4. **Check Size**: Confirm the file is within the 300-line modularity threshold
5. **Check Content**: Validate format, structure, security
6. **Check Permissions** (deployment only): Validate Docker/Linux access controls - informational on Windows

## Audit Checklist

### **Critical Code Quality Checks**

#### Ordering Compliance

> **Note**: Object, import, JSX prop, JSON and Tailwind class ordering is enforced by `perfectionist` + Prettier plugins and surfaces through `smoke:qc`. Verify enforcement is **configured** and the gate passes rather than manually inspecting per-file ordering. `package.json`, YAML and plain arrays (other than arrays used with `.includes`) are not covered; sample those by reading.

- [ ] **Critical**: `eslint-plugin-perfectionist` sorting rules are enabled and enforced
- [ ] **Critical**: Prettier plugins (`sort-json`, `organize-attributes`, `tailwindcss`) are configured
- [ ] **Critical**: `bun run lint` and `bun run format:check` pass (confirms object, import, JSX prop, JSON and Tailwind class ordering, not `package.json` or YAML)
- [ ] **Critical**: Build passes with `--max-warnings 0`

#### Linting and Formatting

- [ ] **Critical**: The gate the target's rules require passes, `bun run smoke:qc:fast` for ordinary work in Spernakit and aidd; any individual check below that it leaves out has its own result
- [ ] **Critical**: `bun run lint` passes with zero errors (`--max-warnings 0`)
- [ ] **Critical**: `bun run format:check` produces no changes
- [ ] **Critical**: `bun run typecheck` passes with zero errors
- [ ] **Critical**: `bun run build` completes successfully
- [ ] **High**: Exported / module-boundary functions have explicit return type annotations (inline/expression/HOF returns are intentionally allowed)

#### Documentation Quality

- [ ] **High**: Non-obvious public APIs have comprehensive JSDoc/TSDoc documentation
- [ ] **Critical**: Complex business logic is clearly explained with context
- [ ] **Critical**: Security-related code has detailed documentation
- [ ] **Critical**: No misleading or outdated comments exist; comments that state a fact about other code were checked against that code
- [ ] **High**: All TODO/FIXME comments have clear ownership and timelines

#### File Organization

- [ ] **Critical**: All files follow naming conventions
- [ ] **Critical**: Files are in appropriate directories
- [ ] **Critical**: No tracked file exceeds 300 lines (`bun run check:max-lines` clean), or `.aidd/project.md` waives the limit
- [ ] **Critical**: Modules use named exports only - no `export default` in application code, no CommonJS (`require`/`module.exports`)
- [ ] **Critical** (Spernakit and derived apps): No environment access outside `configSecrets.ts` and `configLogger.ts` (`bun run check:process-env` clean, and no `env` import from `node:process`)
- [ ] **Critical**: No unused files without clear justification
- [ ] **High**: No unused exports/imports (`bun run check:dead-code` clean; `unused-imports` lint passes)
- [ ] **Critical**: All files are tracked in version control appropriately
- [ ] **Low**: File permissions correct (644 config / 755 executables) - Docker/Linux deployment only; informational on Windows

### **High Priority Code Quality Checks**

#### Code Organization

- [ ] **High**: Import statements are grouped and sorted alphabetically
- [ ] **High**: Tailwind utility class ordering follows consistent patterns (enforced by `prettier-plugin-tailwindcss`)
- [ ] **High**: JSX props are sorted alphabetically (enforced by `perfectionist/sort-jsx-props`)
- [ ] **High**: Configuration arrays are sorted alphabetically
- [ ] **High**: Validation schemas have sorted keys at all levels

#### Comment Quality

- [ ] **High**: Complex algorithms have step-by-step explanations
- [ ] **High**: Business rules and constraints are documented
- [ ] **High**: Performance optimizations are explained
- [ ] **High**: Comments explain "why" rather than "what"
- [ ] **High**: No commented-out code without clear explanation

#### Code Consistency

- [ ] **High**: Consistent patterns across similar components
- [ ] **High**: Uniform error handling approaches
- [ ] **High**: Consistent naming conventions throughout
- [ ] **High**: Similar functionality uses similar implementations
- [ ] **High**: Code follows established architectural patterns

### **Medium Priority Code Quality Checks**

#### Documentation Completeness

- [ ] **Medium**: Internal utility functions have basic documentation
- [ ] **Medium**: Configuration and setup code is explained
- [ ] **Medium**: Data transformation logic is documented
- [ ] **Medium**: File-level comments explain module purpose
- [ ] **Medium**: Constants and configuration values are explained

#### Code Clarity

- [ ] **Medium**: Variable names are descriptive and clear
- [ ] **Medium**: Function names clearly indicate purpose
- [ ] **Medium**: Complex expressions are broken down for readability
- [ ] **Medium**: Magic numbers are replaced with named constants
- [ ] **Medium**: Code structure follows logical flow

### **Low Priority Code Quality Checks**

#### Polish and Refinement

- [ ] **Low**: Consistent spacing and indentation throughout
- [ ] **Low**: Consistent quote style (single vs double)
- [ ] **Low**: Consistent semicolon usage
- [ ] **Low**: Consistent trailing comma usage
- [ ] **Low**: Consistent line length (within reasonable limits)

## Report Template

```markdown
# Code Quality Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Code Quality Score**: [Score]/100
**Critical Issues Found**: [Number]
**High Priority Issues Found**: [Number]
**Medium Priority Issues Found**: [Number]
**Low Priority Issues Found**: [Number]

### Quality Gates Status

- **smoke:qc (aggregate)**: [PASS/FAIL]
- **Lint**: [PASS/FAIL]
- **Format (`format:check`)**: [PASS/FAIL]
- **Type Check (`typecheck`)**: [PASS/FAIL]
- **Build**: [PASS/FAIL]
- **File Size (`check:max-lines`)**: [PASS/FAIL]
- **Process Env (`check:process-env`)**: [PASS/FAIL/target has no such gate]
- **Dead Code (`check:dead-code`)**: [PASS/FAIL]

### Key Findings

- [Ordering compliance assessment]
- [Documentation coverage evaluation]
- [File organization status]
- [Code consistency analysis]

## Detailed Findings

### Critical Issues 🚨

| Issue | Category   | Location    | Description   | Remediation | Timeline |
| ----- | ---------- | ----------- | ------------- | ----------- | -------- |
| [ID]  | [Category] | [File:Line] | [Description] | [Fix]       | [Days]   |

### High Priority Issues ⚠️

| Issue | Category   | Location    | Description   | Remediation | Timeline |
| ----- | ---------- | ----------- | ------------- | ----------- | -------- |
| [ID]  | [Category] | [File:Line] | [Description] | [Fix]       | [Days]   |

### Medium Priority Issues 📋

| Issue | Category   | Location    | Description   | Remediation | Timeline |
| ----- | ---------- | ----------- | ------------- | ----------- | -------- |
| [ID]  | [Category] | [File:Line] | [Description] | [Fix]       | [Days]   |

## Metrics and Analysis

### Ordering Compliance

- **package.json Files**: [Percentage]% compliant
- **Import Statements**: [Percentage]% sorted correctly
- **Tailwind Utility Classes**: [Percentage]% following consistent ordering
- **Configuration Arrays**: [Percentage]% sorted

### Documentation Coverage

> Report qualitatively, not as blanket coverage percentages - "100% public API documentation" is over-engineered for these tools. Focus on whether genuinely non-obvious APIs and security/business-logic are documented.

- **Non-obvious public APIs**: [documented? gaps?]
- **Security / business-logic code**: [documented? gaps?]
- **TODO/FIXME Items**: [Number] total, [Number] with clear ownership

### File Organization

- **Naming/Location**: [compliant? exceptions noted]
- **File Size (`check:max-lines`)**: [Number] files over 300 lines (0 expected when gate passes)
- **Unused Files**: [Number] potentially unused files identified

### Code Consistency

- **Pattern Consistency**: [Percentage]% follow established patterns
- **Naming Consistency**: [Percentage]% use consistent naming
- **Error Handling**: [Percentage]% use consistent error patterns
- **Comment Quality**: [Percentage]% meet professional standards

## Recommendations

### Immediate Actions (0-7 days)

1. [Critical ordering violations]
2. [Build-blocking issues]
3. [Security-related documentation gaps]

### Short-term Actions (1-4 weeks)

1. [High priority ordering improvements]
2. [Documentation standard implementation]
3. [File organization cleanup]

### Long-term Actions (1-3 months)

1. [Comprehensive consistency review]
2. [Automated quality tool improvements]
3. [Team training and standards adoption]

## Next Steps

1. **Immediate**: Fix all critical issues blocking builds
2. **Week 1**: Address high priority ordering and documentation gaps
3. **Week 2**: Clean up file organization and permissions
4. **Month 1**: Implement automated quality checks
5. **Month 3**: Complete comprehensive code quality review

---

**Auditor**: [Name]
**Date**: [Date]
**Next Review**: [Date + 1 month]
```

## Deliverables

### Required Outputs

- **Code Quality Assessment Report**: Comprehensive analysis of current code quality
- **Ordering Compliance Analysis**: Gap analysis and improvement recommendations
- **Documentation Coverage Report**: Documentation gaps and improvement plan
- **File Organization Review**: Cleanup plan for file structure and permissions
- **Quality Standards Guide**: Team guidelines for maintaining code quality

### Success Criteria

- **The gate the target's rules require passes.** The full `smoke:qc`, where they ask for it, covers everything here (lint, format check, typecheck, the build step, `check:max-lines` where the limit is not waived, `check:process-env` where the target has it, and the rest of the gate); `smoke:qc:fast` covers a subset, so check what it leaves out
- **100% ordering compliance** for the non-functional sequences the plugins cover
- **No file over 300 lines** (`check:max-lines` clean), unless `.aidd/project.md` waives the limit
- **Named exports only; no `export default` in application code; no CommonJS**
- **Non-obvious public APIs and security/business-logic documented** (not blanket 100% coverage)
- **Zero misleading or outdated comments**
- **`bun run check:dead-code` clean** (no unused files/exports without justification)
- **95%+ file organization compliance**
- **Consistent code patterns across codebase**
