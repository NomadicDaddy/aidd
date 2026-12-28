---
title: 'Convex Database and Backend Patterns Audit Framework'
last_updated: '2026-12-27'
version: '2.2'
min_convex: '1.31'
category: 'Core Technology'
priority: 'Critical'
estimated_time: '1-2 hours'
prerequisites: 'Convex knowledge, TypeScript familiarity, database concepts'
lifecycle: 'specialized'
frequency: 'Quarterly'
applies_to: 'Applications using Convex as BaaS (any [react+convex] app)'
applicability: 'codebase'
---

# Convex Database and Backend Patterns Audit Framework

> **Severity scale**: P1 = Critical (must fix before next deploy) • P2 = High (fix within the next sprint) • P3 = Medium (fix opportunistically) • P4 = Low (nice to have). The groups in the checklist order the work; a finding's severity follows its impact in the target, not the group it was found in.
>
> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Applicability Gate (Convex Apps Only)

**Run this check FIRST. If this is not a Convex app, end with the not-applicable result and stop.**

This audit targets `[react+convex]` applications. It deliberately does NOT apply to the Spernakit stack (Elysia + Drizzle + SQLite + Bun). Follow each target's live `packageManager`, scripts, and lockfile; do not impose Spernakit's crawltest conventions on an independent Convex app.

```bash
# Confirm Convex usage before auditing
rg '"convex"' package.json    # convex must be a dependency
ls convex/                     # a convex/ directory must exist
ls convex/schema.ts            # a schema must exist
```

If `convex` is absent from `package.json`, or there is no `convex/` directory, or no `convex/schema.ts`: this project is **not applicable**. In an aidd run, answer with `auditStatus: "not_applicable"`, a `notApplicableReason` that says it is not a Convex app and names the checks that found nothing, and an empty `auditFindings`. By hand, record the same in one line. Do not run the rest of this checklist. A check that could not be made, such as a manifest that cannot be read, is not evidence: report the audit as could not run (`auditStatus: "unavailable"`).

## Relationship to Other Audits

CONVEX owns Convex-**specific** anti-patterns and patterns:

- `.filter()` on database queries (use `.withIndex()`)
- mutation → internal-action workflows; no actions called from the browser without a documented reason
- scheduler / `api.*` vs `internal.*` misuse
- Convex Components, crons, and HTTP-action patterns
- Convex schema indexing, generated `Doc/Id/*Ctx` types, `@convex-dev/eslint-plugin`

Generic concerns are **co-owned** with other audits and frequently already tracked there: return types and type safety (CODE_QUALITY), pagination and indexing fundamentals (DATABASE), authentication and authorization (SECURITY), and module boundaries (ARCHITECTURE). Before filing a finding, cross-reference existing features in those audits; prefer linking to the owning audit over duplicating a finding here. This audit can surface **0 new issues** when the others already cover the same violations; that is expected, not a gap.

## Quick Reference - Mandatory Rules

**🚨 CRITICAL - ZERO TOLERANCE VIOLATIONS**

| Rule                   | ✅ Do This                                                                         | ❌ Never Do This                                                       |
| ---------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Database Filtering** | `ctx.db.query('posts').withIndex('by_status', q => q.eq('published', true))`       | `ctx.db.query('posts').filter(q => q.eq(q.field('published'), true))`  |
| **Return Validators**  | `returns: v.array(schema.doc('posts'))`                                            | No return validator, or one that omits a field the handler returns     |
| **Access Control**     | Every public function checks who calls it, or documents why it is open             | `// No auth check for sensitive ops`                                   |
| **Actions**            | `mutation → internal action` pattern                                               | `useAction(api.myAction)` from the browser without a documented reason |
| **Query Limits**       | `.take(100)` or `.paginate(paginationOpts)`                                        | `.collect()` over a table or range that can grow                       |
| **Explicit Table IDs** | `ctx.db.get('posts', id)` and `ctx.db.patch('posts', id, value)`                   | Table-less `ctx.db.get(id)` / `patch(id, value)`                       |
| **Time in Queries**    | Pass the time as an argument, or store a coarse field a scheduled function updates | `Date.now()` in a query: the query doesn't rerun when time passes      |
| **Promises**           | `await` every `ctx.db`, `ctx.scheduler` and `ctx.run*` call                        | A floating promise: the write or the scheduled function can be lost    |
| **TypeScript Version** | Workspace baseline 6.0.3; Convex minimum 5.0.3                                     | Below 5.0.3 or an unexplained workspace-version drift                  |
| **ESLint**             | `@convex-dev/eslint-plugin` recommended flat config                                | Missing plugin or disabled recommended rules                           |

## Executive Summary

**Mandatory Rules (100% Compliance Required)**

1. **Do not use `.filter()` on database queries** - Use `.withIndex()`. Two uses are not findings: `.filter()` on a paginated query whose range an index already narrows, and an array `.filter()` over a small result that is complete
2. **Return type validators REQUIRED on all PUBLIC functions** (queries/mutations/actions); strongly recommended on internal helpers, even for simple functions. The validator must name every field the handler returns: an undeclared field makes the call throw
3. **Access control required** in every public function, using `ctx.auth.getUserIdentity()` or the auth library's own lookup. A deliberately open function says so in a comment
4. **Query performance target**: <100ms execution time is an observability target (verify via the Convex dashboard Functions tab); keep record sets bounded; a few hundred is the healthy default, exact N is workload-dependent. The hard limit is 1 second of user code per query or mutation
5. **Actions are restricted**: Do not call actions directly from the browser without a documented reason; use the mutation → internal action pattern
6. **Explicit table IDs**: On Convex 1.31+, use table-name database APIs (`ctx.db.get('posts', id)`, `patch`, `replace`, and `delete`) so authorization and data-flow reviews can see the table at the call site
7. **TypeScript requirement**: Use the workspace baseline (currently 6.0.3) unless the target documents a compatibility constraint; anything below Convex's 5.0.3 floor is a failure
8. **ESLint enforcement**: Use `@convex-dev/eslint-plugin`'s recommended flat config and investigate any explicit rule override
9. **Only live entry points are public**: every `query`, `mutation` and `action` can be called by anyone who has the deployment URL. One that no client calls is removed or made internal

**Required Patterns (Must Follow)**

- **Schema**: Use `v.object()` with explicit field definitions, no generic typing
- **Functions**: New function syntax (`{ args, returns, handler }`) with mandatory argument AND return validators
- **Queries**: Real-time subscriptions preferred over manual polling
- **Mutations**: Atomic operations with proper error handling
- **Indexes**: Purpose-built indexes, avoid redundant single-field indexes
- **TypeScript**: Use validators for types, `WithoutSystemFields`, and generated `Doc/Id/*Ctx` types
- **Database IDs**: Use explicit table names for `get`, `patch`, `replace`, and `delete` on Convex 1.31+
- **ESLint**: Enforce the recommended rules, listed under [Enforced Rules](#enforced-rules)
- **Components**: Prefer first-party Convex Components over hand-rolled primitives (rate limiting, aggregation, dynamic crons, migrations)
- **Scheduled work**: Use built-in `cronJobs()` in `convex/crons.ts` for static schedules; `@convex-dev/crons` for dynamic ones; always target `internal.*`
- **Environment**: Declare variables in `convex/convex.config.ts` and set them via `bunx convex env set` (per-deployment); `convex.json` is for build/runtime config only

**Performance Standards (Enforced)**

- **Database queries**: Use appropriate indexes, limit results, avoid sequential operations
- **Function design**: Keep functions light and fast, use helper functions for complex logic
- **Real-time updates**: Use Convex's reactive nature for optimal user experience

**Security Requirements (Non-Negotiable)**

- **Input validation**: All user inputs validated with Convex validators
- **Authorization**: Resource-level access control beyond authentication
- **Data sanitization**: Prevent injection attacks and data leakage

## Quick Reference - Common Patterns

### **Database Operations**

```typescript
// ✅ CORRECT: Indexed query with limits
export const getPublishedPosts = query({
	args: { categoryId: v.optional(v.id('categories')) },
	returns: v.array(schema.doc('posts')),
	handler: async (ctx, { categoryId }) => {
		if (categoryId) {
			return await ctx.db
				.query('posts')
				.withIndex('by_category_published', (q) =>
					q.eq('categoryId', categoryId).eq('isPublished', true),
				)
				.take(20);
		}
		return await ctx.db
			.query('posts')
			.withIndex('by_published_date', (q) => q.eq('isPublished', true))
			.take(20);
	},
});

// ❌ WRONG: reads the whole table, whatever the filter keeps, and has no limit
export const getBadPosts = query({
	// Missing return validator!
	handler: async (ctx) =>
		await ctx.db
			.query('posts')
			.filter((q) => q.eq(q.field('isPublished'), true))
			.collect(),
});
```

### **Authentication Pattern**

```typescript
// ✅ CORRECT: one shared lookup, used by every function that needs a signed-in user
export async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Doc<'users'>> {
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'Sign in first' });

	const user = await ctx.db
		.query('users')
		.withIndex('by_clerk_id', (q) => q.eq('clerkId', identity.subject))
		.unique();
	if (!user) throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'User not found' });
	return user;
}

export const createPost = mutation({
	args: { title: v.string(), content: v.string(), categoryId: v.id('categories') },
	returns: v.id('posts'), // insert returns the id, not a document
	handler: async (ctx, args) => {
		const user = await requireUser(ctx);
		return await ctx.db.insert('posts', { ...args, authorId: user._id, isPublished: false });
	},
});
```

### **Action Pattern (Mutation → Internal Action)**

```typescript
// ✅ CORRECT: The mutation records the request and schedules an internal action
export const requestPayment = mutation({
	args: { orderId: v.id('orders'), paymentMethodId: v.string() },
	returns: v.object({ queued: v.literal(true) }), // the outcome is not known yet
	handler: async (ctx, args) => {
		const user = await requireUser(ctx);
		const order = await ctx.db.get('orders', args.orderId);
		if (!order || order.userId !== user._id) throw new Error('Order not found');

		await ctx.db.patch('orders', order._id, { paymentStatus: 'pending' });
		await ctx.scheduler.runAfter(0, internal.payments.charge, args);
		return { queued: true as const };
	},
});

// Internal action (cannot be called from the browser)
export const charge = internalAction({
	args: { orderId: v.id('orders'), paymentMethodId: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		// Call the provider with an idempotency key, then record the outcome in one mutation.
		const transactionId = await chargeCard(args.orderId, args.paymentMethodId);
		await ctx.runMutation(internal.payments.recordCharge, {
			orderId: args.orderId,
			transactionId,
		});
		return null;
	},
});
```

> **Note**: All examples follow the canonical rules in [Mandatory Database Patterns](#mandatory-database-patterns): new function syntax (`{ args, returns, handler }`) with mandatory argument + return validators, `.withIndex()` never `.filter()`, and bounded result sets. This project intentionally enforces stricter standards than the public docs (return validators on all public functions). The examples are fragments: imports are left out, table fields differ from one to the next, and `requireUser` is the helper above.
> References: <https://docs.convex.dev/understanding/best-practices/> • <https://docs.convex.dev/understanding/best-practices/typescript> • <https://docs.convex.dev/understanding/zen>

## Table of Contents

### **🚨 Mandatory Rules (Must Read)**

1. [Applicability Gate (Convex Apps Only)](#applicability-gate-convex-apps-only)
2. [Relationship to Other Audits](#relationship-to-other-audits)
3. [Quick Reference - Mandatory Rules](#quick-reference---mandatory-rules)
4. [Quick Reference - Common Patterns](#quick-reference---common-patterns)
5. [Mandatory Database Patterns](#mandatory-database-patterns)
6. [Required Security Patterns](#required-security-patterns)
7. [Performance Requirements](#performance-requirements)

### **Best Practices (Recommended)**

8. [The Zen of Convex](#the-zen-of-convex)
9. [Schema Design Best Practices](#schema-design-best-practices)
10. [TypeScript-Specific Recommendations](#typescript-specific-recommendations)
11. [Query and Mutation Patterns](#query-and-mutation-patterns)
12. [ESLint Configuration and Enforcement](#eslint-configuration-and-enforcement)
13. [TypeScript Requirements](#typescript-requirements)
14. [Performance Optimization](#performance-optimization)
15. [Security Considerations](#security-considerations)
16. [File Storage and Upload Patterns](#file-storage-and-upload-patterns)
17. [Error Handling Patterns](#error-handling-patterns)
18. [Testing Strategy](#testing-strategy)
19. [Data Migration and Schema Evolution](#data-migration-and-schema-evolution)
20. [Environment and Deployment](#environment-and-deployment)
21. [Scalability and Performance Considerations](#scalability-and-performance-considerations)
22. [Convex Components](#convex-components)
23. [Cron Jobs (Scheduled Recurring Work)](#cron-jobs-scheduled-recurring-work)
24. [HTTP Actions (Webhooks and REST Endpoints)](#http-actions-webhooks-and-rest-endpoints)
25. [Auth Patterns](#auth-patterns)

### **⚠️ Anti-Patterns (Avoid These)**

26. [Common Anti-Patterns to Avoid](#common-anti-patterns-to-avoid)

### **Audit Reporting**

27. [Audit Checklist](#audit-checklist)
28. [Report Template](#report-template)
29. [Deliverables](#deliverables)
30. [References](#references)

> Alignment with official Convex guidance (highlights we enforce):
>
> - Use queries for nearly every app read; keep client state simple (Convex Zen)
> - Keep queries/mutations light & fast (<100ms; few hundred records) (Convex Zen)
> - Actions: use sparingly; do not call actions directly from the browser without a documented reason; prefer mutation → internal action workflows that record progress (Best Practices + Zen)
> - Only schedule and `ctx.run*` internal functions; never reference `api.*` in Convex server code (Best Practices)
> - Use helper TS functions; keep public functions thin; avoid sequential `ctx.runQuery/ctx.runMutation` from actions when a single internal function suffices (Best Practices)
> - Avoid redundant indexes: `by_foo` is usually redundant beside `by_foo_and_bar`, unless results must be sorted by `foo`, then `_creationTime` (Best Practices)
> - Await all promises, and do not read `Date.now()` in queries (Best Practices)
> - Database IDs: on Convex 1.31+, pass the table name explicitly to `get`, `patch`, `replace`, and `delete`
> - TypeScript: TS ≥ 5.0.3 and the workspace baseline where compatible; use validators for types, `WithoutSystemFields`, and generated `Doc/Id/*Ctx` (TypeScript page)
> - ESLint: Use `@convex-dev/eslint-plugin`'s recommended flat config; inspect rather than silently overriding its recommended rules
> - File Storage: Use `_storage` system table for metadata; deprecated `ctx.storage.getMetadata` should not be used
> - Components: Prefer first-party Convex Components (`@convex-dev/rate-limiter`, `@convex-dev/aggregate`, `@convex-dev/crons`, `@convex-dev/migrations`, etc.) over hand-rolled equivalents for non-trivial use cases
> - Environment: Declare variables in `convex.config.ts`, set them per deployment via `bunx convex env set`, and read them through the typed `env` import; NEVER in `convex.json` (no such field)
> - Auth: resolve the caller to a row in `users` through an index; with Clerk, sync users via its webhook into an `internal` mutation

## Pre-flight Checklist

### Pre-Migration Validation

Run these commands before `bunx convex dev` to catch common issues. Use `rg` (ripgrep) for cross-platform compatibility; `grep -r` behaves differently on Windows/macOS/Linux shells.

```bash
# Database filters, which take q. An array filter such as .filter((post) => ...) is not one of them
rg "\.filter\(\s*\(?q\)?\s*=>" convex/ -t ts

# .collect(): judge each hit by whether its table or index range can grow
rg "\.collect\(\)" convex/ -t ts

# Database calls without a table name. A variable that holds a table name also matches; read the line
rg -P "ctx\.db\s*\.(get|patch|replace|delete)\((?!\s*['\"])" convex/ -t ts

# ctx.runAction exists only in actions; it is right only for crossing into the Node.js runtime
rg "ctx\.runAction" convex/ -t ts

# Scheduler usage (good pattern - mutation -> internal action)
rg "ctx\.scheduler\.run(After|At)" convex/ -t ts

# Public functions that reach their handler without a returns validator
# (assumes `returns:` stands before `handler:`; read each hit before filing it)
rg -U -P -o "export const \w+ = (query|mutation|action)\(\{(?:(?!\breturns:|\bhandler:)[\s\S])*\bhandler:" convex/ -t ts

# Every public function: compare the list with what the client really calls
# If the app builds functions with a wrapper (customQuery, customMutation or its own name for one),
# add the wrapper's name here and in the search above, or its functions are missing from both
rg -o "export const \w+ = (query|mutation|action)\(" convex/ -t ts
```

### Common Migration Errors & Solutions

| Error Type                       | Symptom                                         | Solution                                                                                 |
| -------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Internal API Reference Error** | `internal.auth.storeUser` does not exist        | The path is `internal.<folder>.<file>.<function>`: `internal.auth.auth.storeUser`        |
| **Action Context Error**         | `ctx.runAction is not a function` in mutation   | Use `ctx.scheduler.runAfter(0, ...)` instead                                             |
| **Circular Type Error**          | `implicitly has type 'any'` on a handler        | Annotate the handler's return type                                                       |
| **Null/Undefined Error**         | `possibly undefined`                            | Narrow with an `if` that throws or returns; no non-null assertion                        |
| **Unawaited Query**              | `filter is not a function` after `.collect()`   | `await` the query before using it as an array                                            |
| **Return Validation Error**      | The call throws: object contains an extra field | Declare every returned field, use `schema.doc('table')`, or return fewer fields          |
| **Schema Push Refused**          | A stored document doesn't match the schema      | Migrate the rows before narrowing the schema (see [Schema Evolution](#schema-evolution)) |
| **Export Type Error**            | Function not in internal API                    | Use `internalMutation`/`internalQuery` instead of `mutation`/`query`                     |

### Quick Validation Commands

```bash
# Verify internal API structure (files that export internal functions)
rg -l "export const \w+ = internal(Mutation|Query|Action)" convex/ -t ts

# Verify scheduler call targets - should only schedule internal.* (never api.*)
rg "scheduler\.(runAfter|runAt)" convex/ -t ts -A 1 | rg "api\."
# (any matches above are bugs - Convex server code must reference internal.* for scheduling)
```

## Mandatory Database Patterns

### **🚨 CRITICAL: Database Query Rules**

**Rule 1: Do not use `.filter()` on database queries**

```typescript
// ❌ WRONG: .filter() reads every row of the table and then drops most of them
const slow = await ctx.db
	.query('posts')
	.filter((q) => q.eq(q.field('isPublished'), true))
	.take(50);

// ✅ CORRECT: Use .withIndex() so that only matching rows are read
const fast = await ctx.db
	.query('posts')
	.withIndex('by_published_date', (q) => q.eq('isPublished', true))
	.take(50);
```

**A bounded read must still be complete for its question.** Reading `.take(200)` and then filtering, sorting or searching those rows in code gives a wrong answer as soon as the table holds more rows. A leaderboard, a search or a "find a free game" query needs an index that puts the right rows first.

**Rule 2: Return validators REQUIRED on all PUBLIC functions** (strongly recommended on internal helpers)

```typescript
// ❌ WRONG: No return validator
export const badFunction = query({
	args: { id: v.id('posts') },
	handler: async (ctx, args) => {
		return await ctx.db.get('posts', args.id);
	},
});

// ✅ CORRECT: The validator covers the whole document
export const goodFunction = query({
	args: { id: v.id('posts') },
	returns: v.nullable(schema.doc('posts')),
	handler: async (ctx, args) => {
		return await ctx.db.get('posts', args.id);
	},
});

// ❌ WRONG: throws, because the document has more fields than the validator
// returns: v.object({ _id: v.id('posts') })
```

**Rule 3: Always limit query results**

```typescript
// ❌ WRONG: No limits - can return thousands of records
export const getAllPosts = query({
	args: {},
	returns: v.array(schema.doc('posts')),
	handler: async (ctx) => {
		return await ctx.db.query('posts').collect(); // DANGEROUS!
	},
});

// ✅ CORRECT: Use .take() or .paginate()
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';

export const getRecentPosts = query({
	args: { paginationOpts: paginationOptsValidator },
	// Also covers splitCursor and pageStatus, which a hand-written validator tends to miss
	returns: paginationResultValidator(schema.doc('posts')),
	handler: async (ctx, args) => {
		return await ctx.db.query('posts').order('desc').paginate(args.paginationOpts);
	},
});
```

**React side**: consume a paginated query with `usePaginatedQuery` from `convex/react`; it manages the cursor and exposes `results`, `status`, and `loadMore`:

```tsx
import { usePaginatedQuery } from 'convex/react';

import { api } from '../convex/_generated/api';

function PostFeed() {
	const { results, status, loadMore } = usePaginatedQuery(
		api.posts.getRecentPosts,
		{},
		{ initialNumItems: 20 },
	);
	return (
		<>
			{results.map((p) => (
				<Post key={p._id} post={p} />
			))}
			{status === 'CanLoadMore' && <button onClick={() => loadMore(20)}>Load more</button>}
		</>
	);
}
```

## Required Security Patterns

### **Authentication Requirements**

**Every sensitive operation MUST check authentication:**

```typescript
// ✅ CORRECT: Authorization beyond authentication
export const deletePost = mutation({
	args: { postId: v.id('posts') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const user = await requireUser(ctx);

		const post = await ctx.db.get('posts', args.postId);
		if (!post) throw new Error('Post not found');

		// Compare ids of the same kind: both are users._id here, not the provider's subject
		if (post.authorId !== user._id && user.role !== 'admin') {
			throw new Error("Forbidden: Cannot delete others' posts");
		}

		await ctx.db.delete('posts', args.postId);
		return null;
	},
});
```

**Every public function is an entry point**, whether or not the app has a button for it. List them (see [Pre-flight Checklist](#pre-flight-checklist)) and check two things for each: who may call it, and which client code does. A mutation left over from an old screen still lets any caller write.

## Performance Requirements

### **Execution Time Targets**

- **Hard limits** ([Limits](https://docs.convex.dev/production/state/limits)): a query or mutation gets 1 second of user code, and one transaction reads at most 32,000 documents or 16 MiB and writes at most 16,000 documents or 16 MiB. An action gets 30 minutes in the Convex runtime and 25 in Node.js.
- **Functions**: <100ms execution time is an **observability target**, verified via the Convex dashboard Functions tab, NOT a static code-review pass/fail. The code-review proxies below are what an auditor checks statically.
- **Queries**: a few hundred records is the healthy default; bounded `.take(N)` / `.paginate()` is mandatory, but the exact `N` is workload-dependent.
- **Indexes**: Required for all filtering operations

### **Optimization Checklist (static code-review proxies)**

- [ ] All queries use appropriate indexes
- [ ] Result sets are bounded with `.take()` or `.paginate()` (record count is workload-dependent)
- [ ] No use of `.filter()` on database queries
- [ ] Heavy operations moved to internal actions
- [ ] Slow-function target (<100ms) tracked via the Convex dashboard Functions tab, not statically asserted

## The Zen of Convex

Convex is designed around a set of core principles that guide its architecture and usage patterns. Understanding these philosophical approaches will help you build applications that use Convex's strengths effectively.

### Core Principles

1. **Real-time by Default**
    - Design your application with real-time updates as the primary interaction model
    - Embrace subscriptions as the standard way to fetch data that changes over time
    - Avoid manual polling when real-time subscriptions can provide better user experience

2. **Simplicity Over Complexity**
    - Prefer straightforward solutions that use Convex's built-in capabilities
    - Avoid over-engineering solutions when Convex provides simple primitives
    - Focus on business logic rather than infrastructure concerns

3. **Reactive Data Flow**
    - Structure your application to react to data changes rather than imperative updates
    - Use subscriptions to automatically update UI when underlying data changes
    - Design components to be reactive to data changes rather than managing state manually

4. **Consistency and Reliability**
    - Use Convex's transaction guarantees for critical operations
    - Reads are strongly consistent; work handed to an action or the scheduler finishes later, so show its status
    - Build resilient systems that handle failures gracefully

### Philosophical Approaches

- **Server-first**: business logic lives in Convex functions (the single source of truth); keep client-side logic minimal.
- **Design for evolution**: schemas should grow via backward-compatible changes + versioned migrations.

## Schema Design Best Practices

### Table Structure & Indexing

Proper schema design is fundamental to building efficient Convex applications. Follow these guidelines to create performant and maintainable data models.

#### Indexing Strategy

```typescript
// ✅ Good: Comprehensive indexing strategy
import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

export default defineSchema({
	users: defineTable({
		clerkId: v.string(),
		email: v.string(),
		name: v.string(),
		createdAt: v.number(),
		lastSeen: v.number(),
	})
		.index('by_clerk_id', ['clerkId'])
		.index('by_email', ['email'])
		.index('by_last_seen', ['lastSeen']),

	posts: defineTable({
		title: v.string(),
		content: v.string(),
		authorId: v.id('users'),
		categoryId: v.id('categories'),
		publishedAt: v.optional(v.number()),
		isPublished: v.boolean(),
	})
		.index('by_author', ['authorId'])
		.index('by_category_published', ['categoryId', 'isPublished']) // also serves categoryId alone
		.index('by_published_date', ['isPublished', 'publishedAt']), // also serves isPublished alone

	// An index on an array field matches the whole array, not one element: use a join table for tags
	postTags: defineTable({ postId: v.id('posts'), tag: v.string() })
		.index('by_tag', ['tag'])
		.index('by_post', ['postId']),
});
```

#### Indexing Best Practices

1. **Index for Common Queries**
    - Create indexes for fields frequently used in query filters
    - Include indexes for foreign key relationships
    - Consider compound indexes for queries that filter on multiple fields

2. **Order Index Fields Strategically**
    - Put the fields compared with `eq` first, then at most one field used as a range or for sorting
    - A query must use the fields from left to right; it can't skip one
    - An index holds at most 16 fields, and a table at most 32 indexes

3. **Avoid Over-Indexing**
    - Each index adds overhead to write operations
    - Only create indexes that will be used by actual queries
    - Monitor query performance to identify missing indexes

#### Schema Evolution

A push fails while a stored document doesn't match the schema. So a field leaves in three steps:

1. Make it `v.optional(...)` and stop writing it.
2. Remove it from every document with a batched migration that sets it to `undefined`, and check that none is left.
3. Take it out of the schema, the code and the return validators.

Until step 2 is done, functions still return documents that carry the field, so their return validators must keep it, too. For a large table, stage the new validator or index first so that the check runs in the background ([Schemas](https://docs.convex.dev/database/schemas)).

```typescript
// ✅ Good: Backward-compatible schema changes
export const migratePostSchema = internalMutation({
	args: { batchSize: v.optional(v.number()) },
	returns: v.object({ processed: v.number(), completed: v.boolean() }),
	handler: async (ctx, args) => {
		const batchSize = args.batchSize ?? 50;

		const posts = await ctx.db
			.query('posts')
			.withIndex('by_schema_version', (q) => q.eq('schemaVersion', 1)) // avoid .filter(); target legacy version via index
			.take(batchSize);

		for (const post of posts) {
			await ctx.db.patch('posts', post._id, {
				schemaVersion: 2,
				// Add new fields with sensible defaults
				viewCount: 0,
				lastModified: post.createdAt,
				status: post.isPublished ? 'published' : 'draft',
				// Keep existing fields intact
			});
		}

		return {
			processed: posts.length,
			completed: posts.length < batchSize,
		};
	},
});
```

### Data Validation & Types

Robust validation ensures data integrity and prevents errors throughout your application.

#### Comprehensive Validation

```typescript
// ✅ Good: Comprehensive validation
import { v } from 'convex/values';
import { ConvexError } from 'convex/values';

export const createPost = mutation({
	args: {
		title: v.string(),
		content: v.string(),
		categoryId: v.id('categories'),
		tags: v.optional(v.array(v.string())),
		scheduledAt: v.optional(v.number()),
	},
	returns: v.id('posts'),
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) {
			throw new Error('Not authenticated');
		}

		// Get user from database to verify they exist
		const user = await ctx.db
			.query('users')
			.withIndex('by_clerk_id', (q) => q.eq('clerkId', identity.subject))
			.unique();

		if (!user) {
			throw new Error('User not found');
		}

		// Validate title length
		if (args.title.length < 3 || args.title.length > 100) {
			throw new ConvexError({
				code: 'VALIDATION_ERROR',
				message: 'Title must be between 3 and 100 characters',
			});
		}

		// Validate content
		if (args.content.length < 10) {
			throw new ConvexError({
				code: 'VALIDATION_ERROR',
				message: 'Content must be at least 10 characters',
			});
		}

		// Validate category exists
		const category = await ctx.db.get('categories', args.categoryId);
		if (!category) {
			throw new ConvexError({
				code: 'RESOURCE_NOT_FOUND',
				message: 'Category not found',
			});
		}

		// Validate tags
		if (args.tags && args.tags.length > 10) {
			throw new ConvexError({
				code: 'VALIDATION_ERROR',
				message: 'Maximum 10 tags allowed',
			});
		}

		return await ctx.db.insert('posts', {
			...args,
			authorId: user._id,
			createdAt: Date.now(),
			isPublished: false,
		});
	},
});
```

#### Validation Best Practices

1. **CRITICAL: Return Validators REQUIRED on PUBLIC Functions**
    - ❌ FORBIDDEN: public functions without `returns:` property
    - ✅ REQUIRED: `returns: v.object({ success: v.boolean() })`
    - ✅ REQUIRED: `returns: v.null()` for functions that return nothing
    - Mandatory on all PUBLIC queries/mutations/actions; strongly recommended on internal helpers

2. **Use Convex validators on every argument**: `v.*` validators in `args:` give both runtime checks and inferred types; add business-rule checks (lengths, relationships) in the handler with `ConvexError` for structured, code-tagged responses. (Generic input-validation concerns are co-owned with SECURITY.)

## TypeScript-Specific Recommendations

TypeScript integration is one of Convex's strongest features. Follow these guidelines to maximize type safety and developer productivity.

### Type-Safe Schema Definition

```typescript
// ✅ Good: the schema is the only definition; types come from it
import type { WithoutSystemFields } from 'convex/server';

import type { Doc, Id } from './_generated/dataModel';

type Post = Doc<'posts'>;
type NewPost = WithoutSystemFields<Post>;
type PostId = Id<'posts'>;

// ❌ Bad: a hand-written `type Post = { title: string; ... }` beside the schema, which drifts from it
```

### Type-Safe Function Arguments

```typescript
// ✅ Good: argument types come from the validators
import { type Infer, v } from 'convex/values';

const createPostArgs = v.object({
	title: v.string(),
	content: v.string(),
	categoryId: v.id('categories'),
});
type CreatePostArgs = Infer<typeof createPostArgs>;

async function insertPost(ctx: MutationCtx, user: Doc<'users'>, post: CreatePostArgs) {
	return await ctx.db.insert('posts', { ...post, authorId: user._id, isPublished: false });
}
```

### TypeScript Best Practices

1. **Use Generated Types**
    - Use the `Doc<>`/`Id<>` types Convex generates for your database tables
    - Import types from `./_generated/api` for function references
    - Enable strict mode in your TypeScript configuration

(Generic type-utility/documentation practices are co-owned with CODE_QUALITY.)

## Query and Mutation Patterns

Efficient query and mutation patterns are essential for building responsive Convex applications.

### Efficient Query Patterns

```typescript
// ✅ Good: pagination over an indexed range. The cursor comes from Convex; never build one from an _id
export const getPosts = query({
	args: { categoryId: v.id('categories'), paginationOpts: paginationOptsValidator },
	returns: paginationResultValidator(schema.doc('posts')),
	handler: async (ctx, args) => {
		return await ctx.db
			.query('posts')
			.withIndex('by_category_published', (q) =>
				q.eq('categoryId', args.categoryId).eq('isPublished', true),
			)
			.order('desc')
			.paginate(args.paginationOpts);
	},
});
```

#### Query Best Practices

1. **No `.filter()` on database queries**: see the canonical rule in [Mandatory Database Patterns](#mandatory-database-patterns); create indexes for all filtering needs.

2. **Use Indexes Effectively**
    - Always use indexes for filtering and ordering
    - Avoid full table scans with `collect()` on large datasets
    - Use compound indexes for multi-field filtering

3. **Implement Pagination**
    - Never fetch all records at once
    - Use cursor-based pagination for large datasets
    - Limit the number of records returned per request

4. **Filter with Indexes**
    - Apply filters using indexes with `.withIndex()`
    - Create specific indexes for common query patterns
    - If you must filter in code, only do so on small, bounded result sets or after narrowing via indexes and pagination; never fetch unbounded sets

### Mutation Design Patterns

```typescript
// ✅ Good: Atomic operations with proper error handling
export const transferOwnership = mutation({
	args: {
		postId: v.id('posts'),
		newOwnerId: v.id('users'),
	},
	returns: v.object({ success: v.boolean() }),
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error('Not authenticated');

		// Get current post
		const post = await ctx.db.get('posts', args.postId);
		if (!post) {
			throw new ConvexError({
				code: 'RESOURCE_NOT_FOUND',
				message: 'Post not found',
			});
		}

		// Check ownership
		const currentUser = await ctx.db
			.query('users')
			.withIndex('by_clerk_id', (q) => q.eq('clerkId', identity.subject))
			.unique();

		if (!currentUser || post.authorId !== currentUser._id) {
			throw new ConvexError({
				code: 'UNAUTHORIZED',
				message: 'Only the author can transfer ownership',
			});
		}

		// Verify new owner exists
		const newOwner = await ctx.db.get('users', args.newOwnerId);
		if (!newOwner) {
			throw new ConvexError({
				code: 'RESOURCE_NOT_FOUND',
				message: 'New owner not found',
			});
		}

		// Atomic update
		await ctx.db.patch('posts', args.postId, {
			authorId: args.newOwnerId,
			transferredAt: Date.now(),
			previousAuthorId: post.authorId,
		});

		// Log the transfer
		await ctx.db.insert('ownership_transfers', {
			postId: args.postId,
			fromUserId: post.authorId,
			toUserId: args.newOwnerId,
			transferredAt: Date.now(),
		});

		return { success: true };
	},
});
```

#### Mutation Best Practices

- **Mutations are already transactional**: every Convex mutation runs as a single atomic transaction; a thrown error rolls back all writes. You do not need (and cannot manually open) a transaction. Validate inputs and authorization _before_ the first write so an early `throw` aborts cleanly. (Generic validate-before-acting / meaningful-return-value concerns are co-owned with CODE_QUALITY.)

### Actions & Scheduling (workflow)

```typescript
import { v } from 'convex/values';

import { internal } from './_generated/api';
import { internalAction, mutation } from './_generated/server';

// Public mutation: enqueue work and schedule an internal action
export const requestScrape = mutation({
	args: { url: v.string() },
	returns: v.id('scrapeJobs'),
	handler: async (ctx, { url }) => {
		const user = await requireUser(ctx);
		// Check the url against an allowlist here: the server will fetch it.
		const jobId = await ctx.db.insert('scrapeJobs', {
			url,
			userId: user._id,
			status: 'queued',
		});
		await ctx.scheduler.runAfter(0, internal.scrape.runScrape, { jobId });
		return jobId;
	},
});

// Internal action: performs the heavy work and records progress via internal queries/mutations
export const runScrape = internalAction({
	args: { jobId: v.id('scrapeJobs') },
	returns: v.null(),
	handler: async (ctx, { jobId }) => {
		const job = await ctx.runQuery(internal.scrape.getJob, { jobId });
		// ... perform Node-only or long-running work here ...
		await ctx.runMutation(internal.scrape.completeJob, { jobId, result: 'ok' });
		return null;
	},
});
```

- Do not call actions directly from the browser. Convex's docs call it an anti-pattern in most cases, not all: a documented call whose result the client needs at once and that changes nothing is acceptable.
- Keep public API thin; schedule internal work and record progress.
- Each `ctx.runQuery` or `ctx.runMutation` from an action is a transaction of its own, so two reads in a row can disagree. Use a single internal function where the steps belong together.
- Replace `ctx.runAction` with a plain TypeScript function unless it crosses into the Node.js runtime.

### Real-time Subscription Patterns

```typescript
// ✅ Good: Efficient real-time queries
export const getLiveNotifications = query({
	args: {},
	returns: v.array(schema.doc('notifications')),
	handler: async (ctx) => {
		const user = await requireUser(ctx); // the caller's own rows; no userId argument to forge

		return await ctx.db
			.query('notifications')
			.withIndex('by_user_unread', (q) => q.eq('userId', user._id).eq('isRead', false))
			.order('desc')
			.take(50);
	},
});
```

#### Subscription Best Practices

- **Subscription queries are just `query` functions**: every reactive subscription re-runs the query on each relevant write, so the same rules apply with extra weight: index the query, bound the result (`.take()`), enforce authorization inside the handler, and avoid expensive per-invocation computation. The `useQuery`/`usePaginatedQuery` React hooks manage subscription lifecycle automatically; no manual unsubscribe needed.
- **Time does not trigger a rerun**: a query that compares with `Date.now()` keeps its old answer until a document it read changes. Pass a rounded time as an argument, or let a scheduled function set a field such as `isExpired`.

## ESLint Configuration and Enforcement

### **Required ESLint Setup**

All Convex projects MUST use `@convex-dev/eslint-plugin` with ESLint flat config. Use the
target's package manager; with Bun:

```bash
# Install ESLint plugin
bun add --dev @convex-dev/eslint-plugin
```

```javascript
// eslint.config.js — spread the plugin's recommended flat-config array
import convexPlugin from '@convex-dev/eslint-plugin';
import { defineConfig } from 'eslint/config';

export default defineConfig([
	// Other configurations...
	...convexPlugin.configs.recommended,
]);
```

### **Enforced Rules**

The recommended preset of the current major (6.x) enables these nine rules. An older major has
fewer, so compare with the preset that is installed. A disabled recommended rule is a finding
unless the target documents and falsifies a specific exception:

1. **`no-old-registered-function-syntax`** - Requires object syntax for registered functions
2. **`require-args-validator`** - Requires argument validators
3. **`explicit-table-ids`** - Requires table names in database operations
4. **`no-filter-in-query`** - Warns on inefficient database-query `.filter()` calls
5. **`no-top-of-hour-crons`** - Avoids scheduling cron work at peak `:00`
6. **`no-schema-import-cycle`** - Prevents schema-value import cycles
7. **`no-duplicate-indexes`** - Warns on an index whose fields are a prefix of another's
8. **`no-process-env`** - Prefers the typed `env` object over `process.env`
9. **`no-time-or-random-in-queries`** - Disallows reading the time or random values in queries

Three additional rules are available but are not in the recommended preset. Evaluate them for the
target; do not file a missing-rule finding solely because they are absent:

- **`import-wrong-runtime`** - Prevents Convex runtime files importing Node-runtime files
- **`no-collect-in-query`** - Prefers `.take()` or `.paginate()` when result size may grow
- **`require-access-control`** - Requires an access control check in public functions

The plugin does not catch floating promises. Enable `@typescript-eslint/no-floating-promises` for
`convex/`, as Convex's best practices recommend.

### **Next.js Integration**

Next.js 16 removed `next lint`; there, run ESLint itself over `convex/`. For a project on an older version that still uses `next lint`, add the convex directory to its ESLint dirs:

```typescript
// next.config.ts
const nextConfig: NextConfig = {
	eslint: {
		dirs: ['pages', 'app', 'components', 'lib', 'src', 'convex'],
	},
};
```

## TypeScript Requirements

### **Version Requirement**

- **TypeScript**: current workspace baseline 6.0.3. Convex's minimum is 5.0.3; anything below that is a failure. A target below the workspace baseline needs an evidenced compatibility reason, not a generic "current stable" assertion.
- **SDK currency**: on 2026-12-26 npm had `convex` 1.52.0, `@convex-dev/eslint-plugin` 6.0.1 and `convex-test` 0.0.76. Look the versions up again (`bun pm view convex version`) and read the installed ones from `node_modules`, not from the range in `package.json`. Below 1.31 the explicit table IDs don't exist yet; record an upgrade finding instead of claiming that rule is enforced. `convex-test` is pre-1.0, so review changes carefully when upgrading.
- **Configuration**: Use `tsconfig.json` in the Convex folder for typechecking settings

### **Type Safety Best Practices**

```typescript
// ✅ Good: Full type safety with generated types
import { Doc, Id } from './_generated/dataModel';
import { mutation } from './_generated/server';

export const createPost = mutation({
	args: {
		title: v.string(),
		content: v.string(),
		categoryId: v.id('categories'),
	},
	returns: v.id('posts'),
	handler: async (ctx, args): Promise<Id<'posts'>> => {
		const user = await requireUser(ctx);
		// Full type inference from schema
		return await ctx.db.insert('posts', { ...args, authorId: user._id, isPublished: false });
	},
});
```

### **Generated Type Utilities**

- **`Doc<"tableName">`** - Type for documents in a table
- **`Id<"tableName">`** - Type for document IDs
- **`WithoutSystemFields<T>`** - Type without \_id and \_creationTime
- **`TableNames`** - Union of all table names

## Performance Optimization

> **Note**: For comprehensive performance analysis across all technology layers, refer to `PERFORMANCE.md` which provides unified performance auditing guidelines.

Performance optimization is critical for building responsive Convex applications that scale well.

> Aim for queries and mutations to operate on ≤ a few hundred records and complete in <100ms to keep the sync engine snappy (per The Zen of Convex).

### Query Optimization

```typescript
// ✅ Good: Optimized compound queries
export const getPostsWithAuthor = query({
	args: { categoryId: v.id('categories') },
	returns: v.array(v.object({ post: schema.doc('posts'), authorName: v.nullable(v.string()) })),
	handler: async (ctx, { categoryId }) => {
		const posts = await ctx.db
			.query('posts')
			.withIndex('by_category_published', (q) =>
				q.eq('categoryId', categoryId).eq('isPublished', true),
			)
			.take(20);

		// Fetch each author once, and return only what the page shows
		const authorIds = [...new Set(posts.map((post) => post.authorId))];
		const authors = await Promise.all(authorIds.map((id) => ctx.db.get('users', id)));
		const names = new Map(authors.map((author, i) => [authorIds[i], author?.name ?? null]));

		return posts.map((post) => ({ post, authorName: names.get(post.authorId) ?? null }));
	},
});
```

#### Query Optimization Best Practices

- **Avoid N+1 reads**: Convex has no SQL joins, so batch related lookups with `Promise.all(ids.map(id => ctx.db.get('users', id)))` and build a `Map` for O(1) joins rather than awaiting `ctx.db.get` in a loop (as shown above). (Generic data-transfer/denormalization concerns are co-owned with DATABASE.)

### Caching and Aggregation

For counts/sums/stats over a growing table (likes, comments, shares), do **not** hand-roll a "scan up to N rows then cache the result on the parent doc" pattern; it scales poorly and the cache-freshness logic is error-prone. Use **`@convex-dev/aggregate`**, which maintains incrementally-updated counts/sums in O(log n) via a balanced-tree component, or denormalize a counter that mutations increment/decrement transactionally.

```typescript
// ✅ Good: incremental counts via @convex-dev/aggregate (mounted in convex.config.ts)
import { TableAggregate } from '@convex-dev/aggregate';

import { components } from './_generated/api';

const likesByPost = new TableAggregate<{
	Namespace: Id<'posts'>;
	Key: number;
	DataModel: DataModel;
	TableName: 'likes';
}>(components.likesByPost, {
	namespace: (like) => like.postId,
	sortKey: (like) => like._creationTime,
});

export const getLikeCount = query({
	args: { postId: v.id('posts') },
	returns: v.number(),
	handler: async (ctx, { postId }) => await likesByPost.count(ctx, { namespace: postId }),
});
```

The aggregate counts only what is reported to it: every insert, change and delete in the table must also update it, and existing rows need a backfill.

Only fall back to a bounded `.take(N)` scan + cached field when the table is small and bounded by construction; flag any read-time scan over an unbounded, growing table.

### Performance Monitoring

- **Do not time a query or mutation with `Date.now()`**: it returns the same value for the whole call, so a hand-written "slow function" warning never fires ([Runtimes](https://docs.convex.dev/functions/runtimes)). Such a wrapper is a finding.
- **Use the Convex dashboard Functions tab** for execution time, bandwidth, and error-rate metrics. The Convex runtime exposes no `process.memoryUsage`.

## Security Considerations

Security is paramount when building applications with Convex. Follow these guidelines to ensure your application is secure.

### Authentication & Authorization

See the canonical ownership + admin authorization example in [Required Security Patterns](#required-security-patterns) (`deletePost`). Compare ids of the same kind: the provider's `identity.subject` is not a Convex `users._id`, so a check that compares one with the other refuses even the owner.

#### Authentication Best Practices

- **`ctx.auth.getUserIdentity()` in every sensitive function**; treat `null` as unauthenticated. Authorization (ownership/role checks) is separate from authentication and must run after resolving the Convex `users` row. (Generic authn/authz policy is co-owned with SECURITY; link there rather than duplicating findings.)

### Input Validation

```typescript
// ✅ Good: Comprehensive input validation
export const createComment = mutation({
	args: {
		postId: v.id('posts'),
		content: v.string(),
		parentId: v.optional(v.id('comments')),
	},
	returns: v.id('comments'),
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error('Not authenticated');

		// Validate content length
		if (args.content.length < 1 || args.content.length > 1000) {
			throw new ConvexError({
				code: 'VALIDATION_ERROR',
				message: 'Comment must be between 1 and 1000 characters',
			});
		}

		// Sanitize content to prevent XSS.
		// NOTE: naive angle-bracket escaping is NOT sufficient for HTML/Markdown content.
		// For HTML-in-browser rendering, sanitize on the client with DOMPurify / rehype-sanitize
		// at render time. Server-side, prefer storing content as plain text or structured JSON
		// and enforce a max length + allowed charset here.
		const sanitizedContent = args.content.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

		// Get user
		const user = await ctx.db
			.query('users')
			.withIndex('by_clerk_id', (q) => q.eq('clerkId', identity.subject))
			.unique();

		if (!user) throw new Error('User not found');

		// Verify post exists
		const post = await ctx.db.get('posts', args.postId);
		if (!post) {
			throw new ConvexError({
				code: 'RESOURCE_NOT_FOUND',
				message: 'Post not found',
			});
		}

		// If replying to a comment, verify it exists
		if (args.parentId) {
			const parentComment = await ctx.db.get('comments', args.parentId);
			if (!parentComment) {
				throw new ConvexError({
					code: 'RESOURCE_NOT_FOUND',
					message: 'Parent comment not found',
				});
			}
		}

		return await ctx.db.insert('comments', {
			postId: args.postId,
			content: sanitizedContent,
			authorId: user._id,
			parentId: args.parentId,
			createdAt: Date.now(),
		});
	},
});
```

#### Input Validation Best Practices

- **`v.*` argument validators are necessary but not sufficient**: they enforce shape/type at the boundary; add business-rule and length checks in the handler. Naive angle-bracket escaping is NOT XSS-safe (see the `createComment` note above); sanitize HTML at render time on the client. (Generic input-validation / content-security policy is co-owned with SECURITY.)

### Webhook Security

```typescript
// ✅ Good: Secure webhook handling
import { Webhook } from 'svix';

export const clerkWebhook = httpAction(async (ctx, request) => {
	const webhookSecret = env.CLERK_WEBHOOK_SECRET;

	// Verify webhook signature
	const svix_id = request.headers.get('svix-id');
	const svix_timestamp = request.headers.get('svix-timestamp');
	const svix_signature = request.headers.get('svix-signature');

	if (!svix_id || !svix_timestamp || !svix_signature) {
		return new Response('Missing webhook headers', { status: 400 });
	}

	const body = await request.text();

	// Verify signature using Svix
	const wh = new Webhook(webhookSecret);
	let evt;

	try {
		evt = wh.verify(body, {
			'svix-id': svix_id,
			'svix-timestamp': svix_timestamp,
			'svix-signature': svix_signature,
		});
	} catch (err) {
		console.error('Webhook signature verification failed:', err);
		return new Response('Invalid signature', { status: 400 });
	}

	// Process webhook event
	await ctx.runMutation(internal.users.handleClerkWebhook, { event: evt });

	return new Response('OK', { status: 200 });
});
```

#### Webhook Security Best Practices

1. **Verify Webhook Signatures**
    - Always verify webhook signatures to ensure authenticity
    - Use secure secrets for webhook verification
    - Handle signature verification failures gracefully

2. **Validate Webhook Payloads**
    - Validate the structure of webhook payloads
    - Handle unexpected payload formats gracefully
    - Log webhook events for auditing

3. **Implement Idempotency**
    - Design webhook handlers to be idempotent
    - Handle duplicate webhook events
    - Track processed webhook events to prevent replay attacks

## File Storage and Upload Patterns

File handling is a common requirement for many applications. Follow these guidelines to implement secure and efficient file storage with Convex.

### File Upload Best Practices

```typescript
// ✅ Good: hand out an upload URL only to a signed-in user
export const generateUploadUrl = mutation({
	args: {},
	returns: v.string(),
	handler: async (ctx) => {
		await requireUser(ctx);
		return await ctx.storage.generateUploadUrl();
	},
});

// ✅ Good: check the stored file itself, then link it to its owner
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const saveUpload = mutation({
	args: { storageId: v.id('_storage'), fileName: v.string() },
	returns: v.nullable(v.id('files')),
	handler: async (ctx, { storageId, fileName }) => {
		const user = await requireUser(ctx);
		const stored = await ctx.db.system.get('_storage', storageId);
		if (!stored) return null;

		const linked = await ctx.db
			.query('files')
			.withIndex('by_storage_id', (q) => q.eq('storageId', storageId))
			.first();
		if (linked) return null; // before the delete below, so that nobody can remove another's file

		if (stored.size > MAX_BYTES || !ALLOWED_TYPES.has(stored.contentType ?? '')) {
			await ctx.storage.delete(storageId); // return, don't throw: a throw would undo the delete
			return null;
		}
		return await ctx.db.insert('files', {
			storageId,
			fileName,
			ownerId: user._id,
			isPublic: false,
		});
	},
});
```

#### File Upload Best Practices

- **Check size and type after the upload.** An upload URL accepts any file, so a size or type that the client names beforehand proves nothing. Read the real size from the `_storage` system table. Its `contentType` is still only what the uploader sent; where the type matters for safety, look at the bytes in an action.
- **Link each file to its owner**, refuse a `storageId` that already belongs to someone, and clean up uploads that were never linked. The deprecated `ctx.storage.getMetadata` should not be used. (Generic upload-validation hardening is co-owned with SECURITY.)

### File Access Control

```typescript
// ✅ Good: Controlled file access
export const getFileUrl = query({
	args: { fileId: v.id('_storage') },
	returns: v.union(v.string(), v.null()),
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error('Not authenticated');

		const user = await ctx.db
			.query('users')
			.withIndex('by_clerk_id', (q) => q.eq('clerkId', identity.subject))
			.unique();

		if (!user) throw new Error('User not found');

		// Check if user has access to this file
		const fileRecord = await ctx.db
			.query('files')
			.withIndex('by_storage_id', (q) => q.eq('storageId', args.fileId))
			.unique();

		if (!fileRecord) {
			throw new ConvexError({
				code: 'RESOURCE_NOT_FOUND',
				message: 'File not found',
			});
		}

		if (fileRecord.ownerId !== user._id && !fileRecord.isPublic) {
			throw new ConvexError({
				code: 'UNAUTHORIZED',
				message: 'Unauthorized',
			});
		}

		return await ctx.storage.getUrl(args.fileId);
	},
});
```

#### File Access Best Practices

- **Gate `ctx.storage.getUrl()` behind an ownership/visibility check** (as shown above); a Convex storage URL is otherwise an unauthenticated link. Resolve the file's metadata row and confirm `ownerId === user._id` (or `isPublic`) before returning the URL.

## Error Handling Patterns

Robust error handling is essential for building reliable applications. Follow these guidelines to implement effective error handling in your Convex functions.

### Comprehensive Error Handling

```typescript
// ✅ Good: structured errors the client can act on
export const cancelOrder = mutation({
	args: { orderId: v.id('orders') },
	returns: v.null(),
	handler: async (ctx, { orderId }) => {
		const user = await requireUser(ctx);

		const order = await ctx.db.get('orders', orderId);
		// Same answer for "missing" and "not yours", so that ids can't be probed
		if (!order || order.userId !== user._id) {
			throw new ConvexError({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
		}
		if (order.status === 'shipped') {
			throw new ConvexError({ code: 'ORDER_SHIPPED', message: 'Already shipped' });
		}

		await ctx.db.patch('orders', orderId, { status: 'canceled' });
		return null;
	},
});
```

A mutation can't call an outside service. Where one is involved, such as a payment provider, the mutation schedules an internal action (see [Action Pattern](#action-pattern-mutation--internal-action)). Catching an error inside a mutation and returning normally commits the writes made before it; rethrow unless that is intended.

#### Error Handling Best Practices

- **Throw `ConvexError({ code, message })` for client-facing failures**: in production only `ConvexError` payloads reach the client; a plain `Error` arrives as a generic "Server Error". Development deployments show the full message, so test this against a production build. Use a code field for programmatic handling and never leak internals into the message. (Generic logging/observability is co-owned with CODE_QUALITY.)

### Error Recovery Strategies

```typescript
// ✅ Good: Error recovery with retries
export const processWithRetry = internalAction({
	args: {
		taskId: v.id('tasks'),
		attempt: v.optional(v.number()),
	},
	returns: v.union(
		v.object({ success: v.literal(true) }),
		v.object({ retryScheduled: v.boolean(), nextAttempt: v.number() }),
		v.object({ success: v.literal(false), error: v.string() }),
	),
	handler: async (ctx, args) => {
		const attempt = args.attempt ?? 1;
		const maxAttempts = 3;

		const task = await ctx.runQuery(internal.tasks.getTask, {
			taskId: args.taskId,
		});
		if (!task) {
			throw new Error('Task not found');
		}

		try {
			// Attempt to process the task
			const result = await processTask(task);

			// Mark task as completed
			await ctx.runMutation(internal.tasks.completeTask, {
				taskId: args.taskId,
				result,
			});

			return { success: true };
		} catch (error) {
			console.error(`Task processing failed (attempt ${attempt}):`, error);

			if (attempt < maxAttempts) {
				// Schedule retry with exponential backoff
				const delayMs = Math.pow(2, attempt) * 1000;
				await ctx.scheduler.runAfter(delayMs, internal.tasks.processWithRetry, {
					taskId: args.taskId,
					attempt: attempt + 1,
				});

				return { retryScheduled: true, nextAttempt: attempt + 1 };
			} else {
				// Mark task as failed after max attempts
				const message = error instanceof Error ? error.message : String(error);
				await ctx.runMutation(internal.tasks.failTask, {
					taskId: args.taskId,
					error: message,
				});

				return { success: false, error: message };
			}
		}
	},
});
```

#### Error Recovery Best Practices

- **Retry via `ctx.scheduler.runAfter(delay, …)` from an internal action**, passing an incrementing `attempt` arg with exponential backoff and a max-attempts cap (as shown above); each attempt is its own scheduled invocation with a fresh time budget. Convex retries mutations by itself but never actions, because they can have side effects: a retried action must be idempotent.

## Testing Strategy

A comprehensive testing strategy is essential for maintaining the quality and reliability of your Convex application. Follow these guidelines to implement effective testing practices.

### Test Utilities and Fixtures

```typescript
// ✅ Good: seed helpers with real types
import type { WithoutSystemFields } from 'convex/server';

import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';

export async function createTestUser(
	ctx: MutationCtx,
	overrides: Partial<WithoutSystemFields<Doc<'users'>>> = {},
): Promise<Id<'users'>> {
	return await ctx.db.insert('users', {
		clerkId: 'test_user_123',
		email: 'test@example.com',
		name: 'Test User',
		createdAt: 0,
		lastSeen: 0,
		...overrides,
	});
}
```

#### Test Utilities Best Practices

- **`convexTest(schema, modules)` gives a fresh in-memory DB per test**, with `const modules = import.meta.glob('./**/*.ts')`; no manual cleanup needed. Run Vitest with the `edge-runtime` environment.
- **Sign in with `t.withIdentity({ subject: '…' })`**, which returns an accessor whose calls carry that identity. Overwriting `ctx.auth` inside `t.run(...)` does not reach the function under test.
- **The mock is not the backend**: it doesn't enforce the time limit or run crons, and it checks the read and write limits only with `convexTest({ schema, modules, transactionLimits: true })`. A passing test says nothing about what it doesn't check.

### Unit Testing Functions

```typescript
// ✅ Good: call functions through the test accessor
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';

import { api } from './_generated/api';
import schema from './schema';
import { createTestUser } from './testUtils';

const modules = import.meta.glob('./**/*.ts');

it('lets only the author delete a post', async () => {
	const t = convexTest(schema, modules);
	const postId = await t.run(async (ctx) => {
		const authorId = await createTestUser(ctx, { clerkId: 'author' });
		await createTestUser(ctx, { clerkId: 'stranger' });
		const categoryId = await ctx.db.insert('categories', { name: 'Technology' });
		return await ctx.db.insert('posts', {
			title: 'Test Post',
			content: 'Text',
			authorId,
			categoryId,
			isPublished: false,
		});
	});

	// Nobody signed in, then the wrong user, then the author
	await expect(t.mutation(api.posts.deletePost, { postId })).rejects.toThrow();
	const stranger = t.withIdentity({ subject: 'stranger' });
	await expect(stranger.mutation(api.posts.deletePost, { postId })).rejects.toThrow('Forbidden');
	await t.withIdentity({ subject: 'author' }).mutation(api.posts.deletePost, { postId });

	expect(await t.run(async (ctx) => await ctx.db.get('posts', postId))).toBeNull();
});
```

#### Unit Testing Best Practices

- **Assert the auth/authz rejections explicitly**: call each protected function with no identity and with a non-owner identity and assert that it rejects; these negative paths are the ones the validators and auth checks exist to enforce. (Generic test-coverage practice is co-owned with the testing audits.)

### Integration Testing

```typescript
// ✅ Good: a workflow that schedules work, run to its end
it('scrapes a page that was requested', async () => {
	vi.useFakeTimers();
	const t = convexTest(schema, modules);
	await t.run(async (ctx) => await createTestUser(ctx, { clerkId: 'user' }));

	const jobId = await t
		.withIdentity({ subject: 'user' })
		.mutation(api.scrape.requestScrape, { url: 'https://example.com' });
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const job = await t.run(async (ctx) => await ctx.db.get('scrapeJobs', jobId));
	expect(job?.status).toBe('completed');
	vi.useRealTimers();
});
```

#### Integration Testing Best Practices

- **Drive whole workflows through the generated `api.*`**, as the client does, and let scheduled functions finish with `finishInProgressScheduledFunctions` or, for chains, `finishAllScheduledFunctions`. Without that, the test ends before the internal work has run.

## Data Migration and Schema Evolution

As your application evolves, you'll need to update your data models and migrate existing data. Follow these guidelines to manage schema changes effectively.

### Safe Migration Patterns

```typescript
// ✅ Good: Safe migration patterns
export const migrateUserSettings = internalMutation({
	args: {},
	returns: v.object({ completed: v.boolean(), processed: v.number() }),
	handler: async (ctx) => {
		const BATCH = 100;

		// Get users that need migration - use index instead of filter
		const users = await ctx.db
			.query('users')
			.withIndex('by_migration_version', (q) => q.eq('migrationVersion', undefined))
			.take(BATCH);

		// No try/catch per row: a row that can't be migrated must stop the run. Skipped, it would come
		// back in every batch, and the run would never complete.
		for (const user of users) {
			await ctx.db.patch('users', user._id, {
				migrationVersion: 2,
				settings: {
					emailNotifications: user.emailNotifications ?? true,
					theme: user.theme ?? 'light',
				},
				// undefined removes the old fields
				emailNotifications: undefined,
				theme: undefined,
			});
		}

		return { completed: users.length < BATCH, processed: users.length };
	},
});
```

#### Migration Best Practices

- **Migrate in batched `internalMutation`s keyed off an index** (e.g. `by_migration_version`, not `.filter()`), patching forward-compatible fields and returning a `{ completed, processed }` cursor so an orchestrator can drive it to completion. For anything non-trivial, prefer the **`@convex-dev/migrations`** component over hand-rolling the loop.

### Migration Orchestration

```typescript
// ✅ Good: Migration orchestration
export const runMigrations = internalAction({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const migrations = [
			internal.migrations.migrateUserSettings,
			internal.migrations.migratePostSchema,
		];

		for (const migration of migrations) {
			let completed = false;
			while (!completed) {
				({ completed } = await ctx.runMutation(migration, {}));
			}
		}
		return null;
	},
});
```

#### Migration Orchestration Best Practices

- **Drive batches from an `internalAction`** that loops `ctx.runMutation` until `completed`, sequencing dependent migrations in order. Keep each mutation well below its 1-second limit. `bunx convex run` stops waiting after 5 minutes while the action goes on, so read the result from the logs or the data, not from the command.

## Environment and Deployment

Effective environment and deployment practices ensure smooth development workflows and reliable production deployments.

### Configuration Management

```jsonc
// ✅ convex.json - build/runtime config only (NO env vars here)
{
	"functions": "convex/",
	"node": {
		"externalPackages": ["svix", "bcrypt"],
	},
	"generateCommonJSApi": false,
}
```

> **⚠️ Common mistake**: `convex.json` does NOT support an `environment` block. Environment variables are managed **per-deployment** via the Convex dashboard or the CLI:
>
> ```bash
> # Set secrets per deployment (dev/preview/prod)
> bunx convex env set CLERK_WEBHOOK_SECRET "whsec_..."
> bunx convex env set CLERK_JWT_ISSUER_DOMAIN "https://clerk.example.com"
> bunx convex env list
> bunx convex env remove STRIPE_SECRET_KEY
> ```
>
> Secrets are scoped to the deployment (dev, preview, prod) and never leave the Convex backend. Convex server code doesn't read `.env` files; the frontend build and the Convex CLI do.

#### Configuration Best Practices

- **Set Convex server secrets per deployment** via `bunx convex env set` (or the dashboard), NOT in `convex.json` (no `environment` field exists) and NOT in a `.env` file. Declare required variables so that a deploy fails without them (see Environment Validation). Generic secret-hygiene (rotation, never committing secrets) is co-owned with SECRET_HANDLING_RETENTION.

### Deployment Best Practices

```bash
# ✅ Good: Pre-deployment checks (run locally before pushing)
# NOTE: Vitest / convex-test are intentional for the [react+convex] stack.
bunx tsc -p convex          # typecheck Convex functions
bun run lint                # ESLint with @convex-dev/eslint-plugin
bun run test                # convex-test + vitest

# ✅ Good: build the frontend against the deployment that is being deployed to.
# The command runs first, with that deployment's URL in the environment; then the functions are pushed.
# If the build fails, nothing is pushed.
bunx convex deploy --cmd "bun run build" --cmd-url-env-var-name VITE_CONVEX_URL

# ✅ Good: Preview deployment (needs a preview deploy key; deletes one of the same name first)
bunx convex deploy --preview-create "feature-branch-name"
```

There is no `--prod` flag. The target is the deployment of `CONVEX_DEPLOY_KEY` when that is set, and otherwise the production deployment of the project in `CONVEX_DEPLOYMENT`.

> **Preview deployments**: Convex supports per-branch preview deployments when wired to Vercel/Netlify via `CONVEX_DEPLOY_KEY`. Each preview gets its own isolated database and env vars. See <https://docs.convex.dev/production/multiple-deployments>.

#### Deployment Best Practices

- **The published site must talk to the production deployment.** Vite writes `VITE_CONVEX_URL` into the scripts at build time, and a value already in the environment beats `.env.production`. Bun loads `.env.local` into a Bun program, which hands it on to a build it starts, so a build on a developer's machine can carry the local address and pass every gate. Check the built scripts before they are published: they name the production deployment and no `localhost` or `127.0.0.1` address with a port.
- **Backend and site go live one after the other.** For that moment, and for every tab left open, the old site calls the new functions. Keep them compatible with the published client, or remove a function or argument only in the deploy after the client stopped using it.
- **In a terminal without input** the CLI can't ask its confirmation question and stops. A deploy script must handle that openly and not report success halfway.
- Use per-branch preview deployments for isolated staging. Generic CI/CD/rollback practice is co-owned with the deployment audits.

### Environment Validation

```typescript
// ✅ Good: convex/convex.config.ts declares what the backend needs; a deploy checks it
import { defineApp } from 'convex/server';
import { v } from 'convex/values';

const app = defineApp({
	env: {
		CLERK_WEBHOOK_SECRET: v.string(),
		LOG_LEVEL: v.optional(v.union(v.literal('debug'), v.literal('info'))),
	},
});

export default app;

// In any function
import { env } from './_generated/server';

const secret = env.CLERK_WEBHOOK_SECRET; // typed as string
```

#### Environment Validation Best Practices

- **Declare every required variable** as above; otherwise a missing one surfaces as a runtime error deep in a webhook. Undeclared variables are still reachable through `process.env`, without any check. Generic health-check/runbook practice is co-owned with the ops audits.

## Scalability and Performance Considerations

As your application grows, scalability and performance become increasingly important. Follow these guidelines to ensure your Convex application can handle growth.

### Work That Exceeds One Function

```typescript
// ✅ Good: a fixed batch per call, then the next call
export const processLargeDataset = internalMutation({
	args: { cursor: v.union(v.string(), v.null()) },
	returns: v.null(),
	handler: async (ctx, { cursor }) => {
		const page = await ctx.db.query('items').paginate({ cursor, numItems: 200 });

		for (const item of page.page) {
			await ctx.db.patch('items', item._id, { processed: true });
		}

		if (!page.isDone) {
			await ctx.scheduler.runAfter(0, internal.processing.processLargeDataset, {
				cursor: page.continueCursor,
			});
		}
		return null;
	},
});
```

#### Batch Best Practices

- **Bound the batch by count, not by a clock.** A mutation has 1 second of user code, and `Date.now()` stands still while it runs, so "stop when the time is nearly up" never stops. Code that budgets by elapsed time in a query or mutation is a finding.
- **A loop inside one query is still one transaction.** Reading a large table in chunks within a single query counts against the same read limits as `.collect()`. For a report over more data than that, page through an `internalQuery` from an action, or keep the totals with `@convex-dev/aggregate`.
- A query may call `.paginate()` only once; loop over pages across calls, as above.

### Rate Limiting Patterns

```typescript
// ✅ Good: Rate limiting implementation
export const sendMessage = mutation({
	args: { content: v.string(), channelId: v.id('channels') },
	returns: v.id('messages'),
	handler: async (ctx, args) => {
		const user = await requireUser(ctx);

		// Rate limiting check
		const recentMessages = await ctx.db
			.query('messages')
			.withIndex('by_user_time', (q) =>
				q.eq('userId', user._id).gte('createdAt', Date.now() - 60000),
			) // Last minute
			.order('desc')
			.take(10);

		if (recentMessages.length >= 10) {
			throw new ConvexError({
				code: 'RATE_LIMIT_EXCEEDED',
				message: 'Rate limit exceeded. Please wait before sending another message.',
			});
		}

		return await ctx.db.insert('messages', {
			content: args.content,
			channelId: args.channelId,
			userId: user._id,
			createdAt: Date.now(),
		});
	},
});
```

#### Rate Limiting Best Practices

- **Prefer `@convex-dev/rate-limiter`** over the hand-rolled "count recent rows in an index window" pattern above for anything non-trivial; it provides token-bucket/fixed-window primitives with sharding. Throw `ConvexError({ code: 'RATE_LIMIT_EXCEEDED' })` so the client can surface a reset hint.

## Convex Components

Convex Components are reusable, isolated modules that extend your backend; think of them as private mini-backends with their own tables, functions, and schedulers that your app mounts at a path.

### Mounting a Component

```typescript
// convex/convex.config.ts
import persistentTextStreaming from '@convex-dev/persistent-text-streaming/convex.config';
import { defineApp } from 'convex/server';

const app = defineApp();
app.use(persistentTextStreaming);

export default app;
```

### Calling Component APIs

```typescript
// convex/ai/streaming.ts
import { PersistentTextStreaming, StreamIdValidator } from '@convex-dev/persistent-text-streaming';
import type { StreamId } from '@convex-dev/persistent-text-streaming';

import { components } from './_generated/api';

const streaming = new PersistentTextStreaming(components.persistentTextStreaming);

export const createStream = mutation({
	args: {},
	returns: StreamIdValidator,
	handler: async (ctx) => {
		const user = await ctx.auth.getUserIdentity();
		if (!user) throw new Error('Unauthorized');
		return await streaming.createStream(ctx);
	},
});
```

### Persistent Text Streaming (server + client)

`@convex-dev/persistent-text-streaming` streams an LLM response chunk-by-chunk to the browser **and** persists the accumulated text, so a late joiner or a refresh replays the full body from the DB instead of losing it. Two pieces:

```typescript
// convex/http.ts — stream chunks over HTTP via an httpAction, persisting as you go
import { httpRouter } from 'convex/server';

const http = httpRouter();
http.route({
	path: '/chat-stream',
	method: 'POST',
	handler: httpAction(async (ctx, request) => {
		const { streamId } = await request.json();
		// streaming.stream() writes each chunk to the persistent store AND to the Response body
		return await streaming.stream(
			ctx,
			request,
			streamId as StreamId,
			async (ctx, _req, _id, append) => {
				for await (const chunk of callYourLLM()) await append(chunk);
			},
		);
	}),
});
export default http;
```

```tsx
// React client — useStream replays persisted text, then live-tails new chunks
import { useStream } from '@convex-dev/persistent-text-streaming/react';

import { api } from '../convex/_generated/api';

function StreamedMessage({ streamId }: { streamId: string }) {
	const { text, status } = useStream(
		api.chat.getStreamBody, // a query that returns the persisted body for `streamId`
		new URL(`${import.meta.env.VITE_CONVEX_SITE_URL}/chat-stream`),
		/* driven= */ true,
		streamId,
	);
	return <div data-status={status}>{text}</div>;
}
```

Auth note: the httpAction is publicly addressable; verify `ctx.auth.getUserIdentity()` (or a stream-ownership check) before streaming, exactly as with any HTTP action.

### Component Best Practices

1. **Pin Component Versions**: components version independently from the `convex` SDK. Treat them like any other dependency: pin in `package.json`, review changelogs on upgrade.
2. **Mount Once in `convex.config.ts`**: the `defineApp()` graph is the single source of truth; component names there become the keys on `components.*` in generated API.
3. **Do Not Reach Into Component Tables**: components own their schema. Access them only via their public function API; the component's internal `_generated` paths are not stable.
4. **Check Auth at Your Boundary**: components trust the caller; enforce `ctx.auth.getUserIdentity()` in your own public mutation/query before delegating to the component.
5. **Known-good first-party components**: `@convex-dev/rate-limiter` (rate limiting primitives), `@convex-dev/aggregate` (efficient counts/sums), `@convex-dev/crons` (dynamic cron schedules), `@convex-dev/action-cache`, `@convex-dev/persistent-text-streaming`, `@convex-dev/migrations`. Prefer these over hand-rolling equivalents (rate-limiter in particular supersedes the manual pattern in the Rate Limiting Patterns section above for non-trivial use).

## Cron Jobs (Scheduled Recurring Work)

Convex's built-in `cronJobs()` registers deterministic recurring work. Define crons in `convex/crons.ts` and export as default.

```typescript
// convex/crons.ts
import { cronJobs } from 'convex/server';

import { internal } from './_generated/api';

const crons = cronJobs();

crons.interval(
	'expire stale sessions',
	{ minutes: 5 },
	internal.sessionManager.expireStaleSessions,
	{},
);

crons.daily(
	'aggregate daily stats',
	{ hourUTC: 2, minuteUTC: 17 }, // not :00, when everybody's jobs start
	internal.analytics.aggregateDailyStats,
	{},
);

export default crons;
```

### Cron Best Practices

1. **Only Schedule Internal Functions**: never reference `api.*` from `crons.ts`; use `internal.*` so the cron target can't be called from the browser.
2. **A Slow Cron Skips Runs**: at most one run of each cron executes at any moment, and following runs may be skipped while one is still going. Do not write a handler that relies on every run taking place; let it work from what the data says is due.
3. **Keep Each Run Bounded**: crons are mutations/actions under the same time limits as any other function. For large backfills, have the cron enqueue batch work via `ctx.scheduler.runAfter(0, ...)` instead of doing it inline.
4. **Prefer `@convex-dev/crons` for Dynamic Schedules**: the built-in `cronJobs()` is static (known at deploy time). If schedules must change at runtime (per-user digests, customer-configured reports), use the Crons component.

## HTTP Actions (Webhooks and REST Endpoints)

HTTP actions expose raw HTTP handlers at `https://<deployment>.convex.site/<path>` (`.convex.site`, not `.convex.cloud`). Used for webhooks (Clerk, Stripe, Svix), OAuth callbacks, and third-party integrations that need a URL.

```typescript
// convex/http.ts
import { httpRouter } from 'convex/server';

import { clerkWebhook } from './clerkWebhook';

const http = httpRouter();

http.route({
	path: '/clerk-webhook',
	method: 'POST',
	handler: clerkWebhook,
});

export default http;
```

### HTTP Action Best Practices

1. **Verify Signatures Before Any Work**: see the Webhook Security section for the Svix pattern. Return `401/400` before touching `ctx.runMutation`.
2. **Delegate to Internal Mutations**: the HTTP handler should parse, verify, and call `ctx.runMutation(internal.x.y, ...)`. Keep business logic in mutations where it's testable with `convex-test`.
3. **Return Minimal Responses**: webhook providers usually only check status codes; avoid leaking internal state in error bodies.
4. **Rate-Limit External Endpoints**: HTTP actions are publicly addressable. For anything that isn't signature-verified, add IP- or token-based rate limiting (use `@convex-dev/rate-limiter`).
5. **CORS for Browser-Called Endpoints**: if you intentionally call an HTTP action from the browser, set `Access-Control-Allow-Origin` explicitly per-deployment; never `*` for authenticated endpoints.

## Auth Patterns

First find out which provider the target uses, and apply only that part.

### Convex Auth

`@convex-dev/auth` runs authentication entirely inside Convex, with no third-party identity provider. An app built on it is **correctly wired** and must NOT be flagged as "missing Clerk integration."

- **Version 2** is a component: look for `setupConvexAuth({ component: components.auth })` and a setup function per sign-in method, such as `setupGoogle`, in `convex/auth.ts`.
- **Version 1** has `convexAuth(...)` in `convex/auth.ts` and an `authTables` spread in the schema. Do not apply its names to a version 2 app, or the reverse.
- **Allowed redirect origins** of the production deployment hold only the live site. Local ports belong on local deployments alone.
- **A test sign-in** that skips the provider must be impossible on production; check the guard itself, not its comment.

### Clerk

The canonical wire-up:

```typescript
// convex/auth.config.ts
export default {
	providers: [
		{
			domain: process.env.CLERK_JWT_ISSUER_DOMAIN,
			applicationID: 'convex',
		},
	],
};
```

```typescript
// App root (React)
import { ClerkProvider, useAuth } from '@clerk/react';
import { ConvexProviderWithClerk } from 'convex/react-clerk';
import { ConvexReactClient } from 'convex/react';

const convex = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL);

export function App() {
	return (
		<ClerkProvider publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY}>
			<ConvexProviderWithClerk client={convex} useAuth={useAuth}>
				{/* routes */}
			</ConvexProviderWithClerk>
		</ClerkProvider>
	);
}
```

### Clerk Integration Best Practices

1. **`identity.subject` is the Clerk user ID**: it is NOT your Convex `users._id`. Always resolve the Convex user via `.withIndex('by_clerk_id', q => q.eq('clerkId', identity.subject)).unique()` in mutations that act on owned rows.
2. **Sync Users via Webhook**: use a Clerk webhook → `internal.users.upsertFromClerk` mutation to keep your `users` table in sync. Do NOT lazily create users inside read queries (queries must be idempotent / no writes).
3. **Environment**: Set `CLERK_JWT_ISSUER_DOMAIN` (for Convex) and `CLERK_WEBHOOK_SECRET` (for Svix verification) via `bunx convex env set`. Frontend needs `VITE_CLERK_PUBLISHABLE_KEY` at build time (frontend-only; never read by Convex server code).
4. **Handle Token Expiry Gracefully**: `ctx.auth.getUserIdentity()` returns `null` when the JWT has expired; return a consistent `null`/`Unauthorized` shape so the client can trigger a re-sign.

## Common Anti-Patterns to Avoid

Understanding common anti-patterns is as important as following best practices. This section highlights patterns to avoid in your Convex applications.

### Database Design Issues

1. **Missing Indexes for Common Queries**
    - Always create indexes for fields used in query filters
    - Monitor query performance to identify missing indexes
    - Use compound indexes for multi-field filtering

2. **Inappropriate Data Types**
    - Use the most appropriate data type for each field
    - Avoid using strings for numeric or date values
    - Consider future needs when choosing data types

3. **Circular References in Schema**
    - Two tables whose required fields point at each other can't be filled: neither row can be inserted first
    - Make one of the two references nullable

### Query Performance Issues

1. **N+1 Query Problems**
    - Batch fetch related entities instead of fetching them one by one
    - Use `Promise.all` for parallel data fetching
    - Create maps for efficient lookups of related data

2. **Returning Unnecessary Data**
    - Convex always reads whole documents; what can be saved is what is returned and how many are read
    - Use pagination to limit the number of records
    - Move large, rarely needed fields into a table of their own

3. **Missing Pagination**
    - Never fetch all records at once
    - Use cursor-based pagination for large datasets
    - Limit the number of records returned per request

### Security Vulnerabilities

1. **Missing Authentication Checks**
    - Always verify user identity in mutations
    - Implement proper authentication flows
    - Handle unauthenticated users gracefully

2. **Insufficient Authorization**
    - Verify users have permission to perform actions
    - Check resource ownership before modifications
    - Implement role-based access control when needed

3. **Data Leakage in Queries**
    - Filter data based on user permissions
    - Avoid returning sensitive information in queries
    - Implement proper access controls

### Architecture Problems

1. **Monolithic Functions**
    - Break large functions into smaller, focused functions
    - Separate concerns between different functions
    - Create reusable utility functions

2. **Tight Coupling Between Components**
    - Design components to be loosely coupled
    - Use well-defined interfaces between components
    - Avoid direct dependencies between unrelated functions

3. **Missing Error Handling**
    - Implement comprehensive error handling
    - Provide meaningful error messages
    - Log errors for debugging and monitoring

### Real-time Performance Issues

1. **Inefficient Subscription Queries**
    - Optimize queries used in subscriptions
    - Limit the amount of data returned by subscriptions
    - Use indexes for subscription queries

2. **Excessive Real-time Subscriptions**
    - Only subscribe to data that is actually needed
    - Unsubscribe from data when it's no longer needed
    - Consider batching updates for rapidly changing data

3. **Client-Side Filtering**
    - Filter data on the server, not the client
    - Use an index range on the server
    - Avoid fetching unnecessary data

### Data Consistency Issues

1. **Non-Atomic Operations**
    - Use transactions for related operations
    - Design mutations to complete fully or not at all
    - Handle errors appropriately to avoid partial updates

2. **Work That Finishes Later**
    - Reads and mutations are strongly consistent; scheduled functions and actions finish later
    - Store the status of such work and show it to the user
    - Let a late update check the current state before it writes, so that it can't undo a finished one

3. **Missing Data Validation**
    - Validate all inputs in mutations
    - Enforce business rules at the data layer
    - Use Convex's built-in validators for basic type checking

By following these best practices and avoiding common anti-patterns, you'll be well on your way to building robust, scalable, and maintainable applications with Convex.

## Audit Checklist

### Critical Checks 🚨

- [ ] No `.filter()` on database queries, apart from the two exceptions in the Executive Summary
- [ ] All PUBLIC functions have `returns:` validators that cover every field they return
- [ ] Every public function checks its caller or documents why it is open, and a client really calls it
- [ ] No undocumented action calls from the browser (`useAction(api.*)`)
- [ ] Convex SDK is at least 1.31 and every `get` / `patch` / `replace` / `delete` call uses an explicit table name
- [ ] `@convex-dev/eslint-plugin`'s recommended config is spread into flat config; all rules of the installed preset are active
- [ ] TypeScript meets the 5.0.3 minimum and either matches the workspace baseline or has an evidenced compatibility exception
- [ ] The built site names the production deployment and no local address
- [ ] Every promise is awaited

### High Priority Checks ⚠️

- [ ] Query results bounded with `.take()` or `.paginate()` (exact N is workload-dependent)
- [ ] No bounded sample is filtered, sorted or searched in code as if it were the whole table
- [ ] No `Date.now()` in queries, and no time budget or timing by `Date.now()` in queries or mutations
- [ ] A field leaves the schema only after every stored document has lost it
- [ ] Function execution time <100ms, verified via Convex dashboard, not statically asserted
- [ ] Proper authorization beyond authentication
- [ ] Schema uses explicit `v.object()` field definitions
- [ ] Indexes purpose-built for query patterns

### Medium Priority Checks 📋

- [ ] Real-time subscriptions preferred over manual polling
- [ ] Atomic operations in mutations with proper error handling
- [ ] Helper functions used for complex logic
- [ ] File uploads use proper storage patterns
- [ ] Environment configuration properly managed

### Low Priority Checks 💡

- [ ] Testing strategy implemented (unit, integration, E2E)
- [ ] Data migration patterns documented
- [ ] Performance monitoring in place
- [ ] Scalability considerations documented
- [ ] Code organization follows project conventions

## Report Template

```markdown
# Convex Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Convex Score**: [Score]/100
**Critical Issues Found**: [Number]
**High Priority Issues Found**: [Number]
**Convex Coverage**: [Percentage]%

### Key Findings

- [Summary of major findings]

## Detailed Findings

### Critical Issues 🚨

| Issue | Description   | Impact   | Remediation | Timeline |
| ----- | ------------- | -------- | ----------- | -------- |
| [ID]  | [Description] | [Impact] | [Fix]       | [Days]   |

### High Priority Issues ⚠️

| Issue | Description   | Impact   | Remediation | Timeline |
| ----- | ------------- | -------- | ----------- | -------- |
| [ID]  | [Description] | [Impact] | [Fix]       | [Days]   |

### Medium Priority Issues 📋

| Issue | Description   | Impact   | Remediation | Timeline |
| ----- | ------------- | -------- | ----------- | -------- |
| [ID]  | [Description] | [Impact] | [Fix]       | [Days]   |

## Recommendations

### Immediate Actions (0-7 days)

1. [Critical fixes]

### Short-term Actions (1-4 weeks)

1. [Important improvements]

### Long-term Actions (1-3 months)

1. [Strategic enhancements]

## Metrics and KPIs

- **Function Validator Coverage**: [X]% (Target: 100%)
- **Database Query Optimization**: [X]% using .withIndex() (Target: 100%)
- **Security Implementation**: [X]% functions with auth checks (Target: 100%)
- **Performance Compliance**: [X]% functions under 100ms (Target: 95%)

## Next Audit Date

Recommended: [Date] (Quarterly - see frontmatter `frequency`. Monthly if active Convex development or recent component/SDK upgrade.)
```

## Deliverables

- An applicability result and installed-version inventory for Convex, the ESLint plugin,
  TypeScript, and `convex-test`.
- A report that covers every checklist section with `file:line` evidence and distinguishes
  recommended-preset failures from optional lint rules.
- An explicit-table-ID migration/upgrade finding when the installed SDK predates Convex 1.31.
- Valid `feature.json` records for confirmed actionable findings, using the shared severity mapping.

## References

- [Convex Best Practices](https://docs.convex.dev/understanding/best-practices)
- [Convex ESLint Rules](https://docs.convex.dev/linting/overview)
- [Convex Limits](https://docs.convex.dev/production/state/limits)
- [Convex TypeScript Best Practices](https://docs.convex.dev/understanding/best-practices/typescript)
- [Convex Package Versions](https://www.npmjs.com/package/convex?activeTab=versions)
