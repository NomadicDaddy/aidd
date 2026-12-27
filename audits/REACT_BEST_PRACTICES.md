---
title: 'React Best Practices Audit (Vercel)'
last_updated: '2026-12-26'
version: '2.8'
category: 'Frontend'
priority: 'High'
estimated_time: '2-3 hours'
frequency: 'Monthly'
lifecycle: 'active'
---

# React Best Practices Audit

Based on [Vercel's React Best Practices](https://vercel.com/blog/introducing-react-best-practices),
synchronized against
[`vercel-labs/agent-skills@18e8440`](https://github.com/vercel-labs/agent-skills/tree/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/react-best-practices).

Comprehensive performance optimization guide covering all 70 upstream rules across 8 categories,
plus explicit Spernakit adaptations. Rules are prioritized by impact from critical
(eliminating waterfalls, reducing bundle size) to incremental (advanced patterns).

## Executive Summary

**🎯 Critical Priorities**

- **Eliminate async waterfalls**: Each sequential await adds full network latency (2-10× improvement potential)
- **Reduce bundle size**: Directly affects Time to Interactive and Largest Contentful Paint
- **Optimize re-renders**: Minimizes wasted computation and improves UI responsiveness
- **Server-side performance**: Eliminates server-side waterfalls and reduces response times

**📋 Essential Standards (Required)**

- **Waterfall elimination**: Parallelize independent async operations
- **Bundle optimization**: Direct imports, code splitting, lazy loading
- **Server-side patterns**: LRU caching, proper authentication on every endpoint
- **Client-side efficiency**: TanStack Query, deduplication, event listener optimization

**⚡ Performance Impact Levels**

- **CRITICAL**: Waterfalls (2-10× improvement), bundle size (200-800ms import cost), server-side data fetching
- **HIGH**: Server-side performance, client-side data fetching
- **MEDIUM**: Re-render optimization, rendering performance, JavaScript micro-optimizations
- **LOW**: Advanced patterns, minor optimizations

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Pre-Audit Setup

Before beginning the audit, establish a quality baseline and verify the target application is correctly configured:

1. **Establish the baseline**: Use the gate the project allows for ordinary work (`bun run smoke:qc:fast` where it exists), or its retained result for the audited commit.
2. **Verify React Compiler is compiling, not merely configured**: Build the frontend and list the emitted chunks that carry the compiler's cache sentinel: `grep -ao "react.memo_cache_sentinel" frontend/dist/assets/*.js | sort | uniq -c`. React DOM's own runtime contains the string **once**, so a single hit in the chunk that holds `react-dom` is what a build **without** the compiler gives; compiled output shows as hits in application chunks, or as more than one hit if everything is in one chunk. No such hit with `babel-plugin-react-compiler` configured is itself a **High** finding (configured but not compiling: `@vitejs/plugin-react` 6, for example, silently ignores the old `react({ babel: … })` option and needs `reactCompilerPreset()` through `@rolldown/plugin-babel`), and it turns off every compiler-based suppression in this audit. Finding the plugin name in `vite.config.ts` or `package.json` is not verification.
3. **Verify bundle optimization**: Where the target uses `lucide-react`, confirm `lucideDirectImportsPlugin` is present in `frontend/vite.config.ts`.
4. **Inspect bundle output**: Run `bun run build:frontend` and review the generated chunks in `frontend/dist/assets/`. Look for unexpectedly large chunks (>300KB) that should be code-split.
5. **Check for manual memoization**: Search `frontend/src` for `useMemo`, `useCallback`, `React.memo`, and `memo(`. In projects where the compiler is verified compiling these should be rare (only justified by `'use no memo'`, a measurable hot path, or a value that must stay stable because it is an effect dependency).
6. **Review data-fetching patterns**: Search for raw `fetch()` inside `useEffect`; all server state should use TanStack Query (`useQuery`, `useMutation`).

## Spernakit Applicability

This audit is adapted from Vercel's React Best Practices skill, which targets **Next.js** with React Server Components (RSC), Server Actions, and SSR streaming. Spernakit applications use **React 19 + Vite** (client-only SPA) with an **Elysia** backend: no RSC, no SSR, no Server Actions.

### Rules That Do NOT Apply to Spernakit

These rules reference Next.js/RSC-only features and should be **skipped** during audits of spernakit apps:

| Skill Rule ID                          | Rule                                   | Why N/A                                       |
| -------------------------------------- | -------------------------------------- | --------------------------------------------- |
| `server-cache-react`                   | React.cache() deduplication            | RSC-only API; the client build caches nothing |
| `server-dedup-props`                   | Avoid duplicate RSC serialization      | No RSC prop serialization boundary            |
| `server-serialization`                 | Minimize RSC→client data               | No RSC→client boundary                        |
| `server-parallel-fetching`             | Parallel RSC component composition     | No async server components                    |
| `rendering-hydration-suppress-warning` | Suppress expected hydration mismatches | SSR-only; no hydration in client SPA          |

> **Note**: `async-suspense-boundaries`, `server-auth-actions`, and `server-hoist-static-io` are written for Next.js upstream but are **not** N/A: they apply in the adapted form of 1.6 and 1.7, 3.1, and 3.6.

> **Note**: `server-no-shared-module-state` is **not** N/A for spernakit. Although the source skill frames it for RSC/SSR concurrency, the underlying hazard (module-scope mutation holding per-request data) applies to any long-lived concurrent server process, including Elysia on Bun. See [3.5 Avoid Shared Module State for Request Data](#35-avoid-shared-module-state-for-request-data).

### Spernakit Equivalents

| Vercel Pattern                   | Spernakit Equivalent                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `next/dynamic` with `ssr: false` | `React.lazy()` with `.then(m => ({ default: m.Name }))`                                                                                       |
| SWR for data fetching            | TanStack Query (`useQuery`, `useMutation`)                                                                                                    |
| Server Actions with auth         | Elysia route options from the auth plugin (`requireAuth: true`, `requireRole: 'ADMIN'`), plus the workspace access guards                     |
| `React.cache()` per-request      | LRU cache in backend services (cross-request)                                                                                                 |
| `optimizePackageImports`         | `lucideDirectImportsPlugin` in vite.config.ts (auto-transforms barrel imports at build time); direct imports from source paths for other libs |
| `after()` for non-blocking work  | Elysia's `onAfterResponse` hook, or a promise that is not awaited and has a `.catch()`                                                        |

### React Compiler Impact

Where **`babel-plugin-react-compiler`** is verified compiling (Pre-Audit Setup step 2), it automatically memoizes values, callbacks, and JSX inside components and hooks. Do not assume this from the stack: a target can configure the compiler and compile nothing. In projects where compilation is verified, the following rules become **informational only**; the compiler handles these automatically:

| Rule                                        | What Compiler Handles                       |
| ------------------------------------------- | ------------------------------------------- |
| 5.2 (Extract to memo'd components)          | Automatic memoization of component subtrees |
| 5.8 (Hoist default non-primitive props)     | Stable default value references             |
| 5.10 (Avoid useMemo for simple expressions) | Compiler skips memo for trivial expressions |
| 6.3 (Hoist static JSX)                      | Static elements cached per instance         |

**Audit guidance**: With React Compiler **verified compiling**, **suppress** these patterns entirely: do not report them, not even as low-priority findings. Where the compiler is absent, or configured but not compiling, these four rules apply in full and manual memoization is doing real work. Only surface a finding when the component carries a `'use no memo'` directive (which opts out of compiler optimization) **or** has a profiled, measurable hot path that the compiler demonstrably failed to handle.

**What the compiler does not do** (do not suppress these):

- **Skipped components**: It leaves out, without failing the build, any component or hook that breaks the Rules of React (such as reading or writing a ref during render), has a `react-hooks` lint rule disabled, or uses syntax it does not support yet (such as `try`/`finally`). The `recommended` preset of `eslint-plugin-react-hooks` reports the rule violations, the compiler's `logger` option lists every skipped function, and React DevTools badges the components that did compile. Suppression holds only for those.
- **Effects and chained steps**: It never splits an effect, and it can memoize a chain such as filter-then-sort as one step (see 5.14).
- **Code outside components and hooks**: Plain functions are not memoized, and a cached result is not shared between components.
- **Causes of re-renders**: Broad subscriptions, state set in effects, and components defined inside components (5.1, 5.3-5.7, 5.9, 5.11-5.13) stay as costly as before.

React recommends leaving existing `useMemo`/`useCallback` in place unless its removal is tested, since removal can change compilation output.

### React 19.3

React 19.3 added `<ViewTransition>`, refs on `<Fragment>`, and `browser()` (SSR only). Their absence is not a finding. Where `<ViewTransition>` is used, the code must not also call `document.startViewTransition` itself: React interrupts it.

### Rules That Fully Apply

Every rule not listed as N/A above applies to spernakit apps, with the noted adaptations.

## Table of Contents

- [Pre-Audit Setup](#pre-audit-setup)

1. [Eliminating Waterfalls](#1-eliminating-waterfalls) - **CRITICAL**
2. [Bundle Size Optimization](#2-bundle-size-optimization) - **CRITICAL**
3. [Server-Side Performance](#3-server-side-performance) - **HIGH**
4. [Client-Side Data Fetching](#4-client-side-data-fetching) - **HIGH**
5. [Re-render Optimization](#5-re-render-optimization) - **MEDIUM**
6. [Rendering Performance](#6-rendering-performance) - **MEDIUM**
7. [JavaScript Performance](#7-javascript-performance) - **MEDIUM**
8. [Advanced Patterns](#8-advanced-patterns) - **LOW**

- [Deliverables and Success Criteria](#deliverables-and-success-criteria)

---

## 1. Eliminating Waterfalls

**Impact: CRITICAL (2-10× improvement)**

Waterfalls are the #1 performance killer. Each sequential await adds full network latency. Eliminating them yields the largest gains.

### 1.1 Check Cheap Conditions Before Async Flags

**Impact: HIGH** (avoids unnecessary async work when a synchronous guard already fails)

> **Skill rule**: `async-cheap-condition-before-await`

When a branch uses `await` for a flag or remote value and also requires a **cheap synchronous** condition (local props, request metadata, already-loaded state), evaluate the cheap condition **first**. Otherwise you pay for the async call even when the compound condition can never be true.

This is a specialization of [Defer Await Until Needed](#12-defer-await-until-needed) for `flag && cheapCondition` style checks.

❌ **Incorrect** (pays for async even when guard fails):

```typescript
const isEnabled = await getFlag('bulk-export');

if (isEnabled && rows.length > 0) {
	await exportRows(rows);
}
```

✅ **Correct** (fetches only when needed):

```typescript
if (rows.length > 0) {
	const isEnabled = await getFlag('bulk-export');
	if (isEnabled) {
		await exportRows(rows);
	}
}
```

Keep the original order if the synchronous condition is expensive, depends on the flag, or you must run side effects in a fixed order. Never move work ahead of an authorization check.

### 1.2 Defer Await Until Needed

**Impact: HIGH** (avoids blocking unused code paths)

> **Skill rule**: `async-defer-await`

Move `await` operations into the branches where they're actually used to avoid blocking code paths that don't need them.

❌ **Incorrect** (blocks both branches):

```typescript
async function handleRequest(userId: string, skipProcessing: boolean) {
	const userData = await fetchUserData(userId);

	if (skipProcessing) {
		return { skipped: true }; // Returns immediately but still waited for userData
	}

	return processUserData(userData); // Only this branch uses userData
}
```

✅ **Correct** (only blocks when needed):

```typescript
async function handleRequest(userId: string, skipProcessing: boolean) {
	if (skipProcessing) {
		return { skipped: true }; // Returns immediately without waiting
	}

	const userData = await fetchUserData(userId); // Fetch only when needed
	return processUserData(userData);
}
```

### 1.3 Dependency-Based Parallelization

**Impact: CRITICAL** (2-10× improvement)

> **Skill rule**: `async-dependencies`

For operations with partial dependencies, use parallelization to maximize concurrency.

❌ **Incorrect** (profile waits for config unnecessarily):

```typescript
const [user, config] = await Promise.all([fetchUser(), fetchConfig()]);
const profile = await fetchProfile(user.id); // Config waited even though not needed for profile
```

✅ **Correct** (config and profile run in parallel, `fetchUser` called once):

```typescript
const userPromise = fetchUser();
const profilePromise = userPromise.then((user) => fetchProfile(user.id));
const [user, config, profile] = await Promise.all([userPromise, fetchConfig(), profilePromise]);
```

Or use libraries like `better-all` for complex dependency chains (not a spernakit dependency; reference only).

### 1.4 Prevent Waterfall Chains in API Routes

**Impact: CRITICAL** (2-10× improvement)

> **Skill rule**: `async-api-routes`

In API routes and Server Actions, start independent operations immediately, even if you don't await them yet.

❌ **Incorrect** (config waits for auth, data waits for both):

```typescript
export async function GET(request: Request) {
	const session = await auth(); // First wait
	const config = await fetchConfig(); // Second wait
	const data = await fetchData(session.user.id); // Third wait
	return Response.json({ data, config });
}
```

✅ **Correct** (auth and config start immediately):

```typescript
export async function GET(request: Request) {
	const sessionPromise = auth(); // Start immediately
	const configPromise = fetchConfig(); // Start immediately
	const session = await sessionPromise;
	const [config, data] = await Promise.all([configPromise, fetchData(session.user.id)]);
	return Response.json({ data, config });
}
```

> **Important**: If `auth()` rejects first, nothing awaits `configPromise`, and its own rejection would be unhandled and can stop the server process. When a promise that was started early can fail, attach a handler at once (`configPromise.catch(() => {})`); the later `await` still sees the error.

### 1.5 Promise.all() for Independent Operations

**Impact: CRITICAL** (2-10× improvement)

> **Skill rule**: `async-parallel`

When async operations have no interdependencies, execute them concurrently using `Promise.all()`.

❌ **Incorrect** (sequential execution, 3 round trips):

```typescript
const user = await fetchUser();
const posts = await fetchPosts();
const comments = await fetchComments();
```

✅ **Correct** (parallel execution, 1 round trip):

```typescript
const [user, posts, comments] = await Promise.all([fetchUser(), fetchPosts(), fetchComments()]);
```

> **Audit scope**: This helps only where the operations can really overlap. A synchronous SQLite driver such as `bun:sqlite` runs its queries one after another whatever wraps them, so sequential reads through it are not a finding.

### 1.6 Strategic Suspense Boundaries

**Impact: HIGH** (faster initial paint)

> **Skill rule**: `async-suspense-boundaries`

Use Suspense boundaries with `React.lazy()` to show the wrapper UI immediately while heavy components load.

> **Spernakit note**: In RSC apps, Suspense streams server-rendered HTML. In spernakit (client SPA), Suspense works with `React.lazy()` for code-split components and with TanStack Query's suspense mode.

❌ **Incorrect** (entire page blocked by heavy component):

```tsx
import { HeavyChart } from './HeavyChart';

function Dashboard() {
	return (
		<div>
			<Sidebar />
			<Header />
			<HeavyChart /> {/* Blocks entire page render */}
			<Footer />
		</div>
	);
}
```

✅ **Correct** (wrapper shows immediately, chart loads async):

```tsx
import { lazy, Suspense } from 'react';

const HeavyChart = lazy(() => import('./HeavyChart').then((m) => ({ default: m.HeavyChart })));

function Dashboard() {
	return (
		<div>
			<Sidebar />
			<Header />
			<Suspense fallback={<Skeleton />}>
				<HeavyChart /> {/* Loads independently */}
			</Suspense>
			<Footer />
		</div>
	);
}
```

---

### 1.7 Share Promises Across Components with use()

**Impact: HIGH** (eliminates duplicate fetches)

> **Skill rule**: `async-suspense-boundaries`, its shared-promise alternative.

> **Spernakit note**: Components that call `useQuery` with the same key already share one request (4.3), so that is **not** a finding and needs no shared promise. This rule covers data that does not come from TanStack Query. The promise passed to `use()` must be created outside render or come from a cache: one created during render is new on every render, so it fetches again and shows the Suspense fallback again.

❌ **Incorrect** (new promise and new request on every render):

```tsx
function Dashboard() {
	const userPromise = getUser(); // Runs again whenever Dashboard renders

	return (
		<Suspense fallback={<Skeleton />}>
			<UserStats userPromise={userPromise} />
			<RecentActivity userPromise={userPromise} />
		</Suspense>
	);
}
```

✅ **Correct** (one cached promise shared across components):

```tsx
import { Suspense, use } from 'react';

let userPromise: Promise<User> | undefined;
const loadUser = () => (userPromise ??= getUser()); // Same promise on every render

function Dashboard() {
	return (
		<div>
			<Header />
			<Suspense fallback={<Skeleton />}>
				<UserStats userPromise={loadUser()} />
				<RecentActivity userPromise={loadUser()} />
			</Suspense>
		</div>
	);
}

function UserStats({ userPromise }: { userPromise: Promise<User> }) {
	const user = use(userPromise); // Unwraps shared promise
	return <div>{user.name}</div>;
}

function RecentActivity({ userPromise }: { userPromise: Promise<User> }) {
	const user = use(userPromise); // Reuses the same promise
	return <div>{user.lastActivity}</div>;
}
```

A cached promise also keeps a rejection and the previous user's data: clear it after a failure, a write, and a logout, and put an Error Boundary around the consumers.

**When NOT to use this pattern**:

- Critical data needed for layout decisions (affects positioning)
- Small, fast queries where Suspense overhead isn't worth it
- When you want to avoid layout shift (loading → content jump)

---

## 2. Bundle Size Optimization

**Impact: CRITICAL**

Reducing initial bundle size improves Time to Interactive and Largest Contentful Paint.

### 2.1 Avoid Barrel File Imports

**Impact: CRITICAL** (200-800ms import cost, slow builds)

Import directly from source files instead of barrel files. Many icon and component libraries can have up to 10,000 re-exports in their entry file.

❌ **Incorrect** (imports entire library):

```tsx
import { Check, X, Menu } from 'lucide-react'; // Loads 1,583 modules, ~2.8s extra in dev
import { Button, TextField } from '@mui/material'; // Loads 2,225 modules, ~4.2s extra in dev
```

✅ **Correct** (imports only what you need):

```tsx
import Check from 'lucide-react/icons/check';
import X from 'lucide-react/icons/x';
import Menu from 'lucide-react/icons/menu'; // Loads only 3 modules

import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
```

> **Note**: Next.js has `optimizePackageImports` to auto-transform barrel imports. Spernakit apps use `lucideDirectImportsPlugin` in `vite.config.ts` to automatically transform lucide-react barrel imports to direct imports at build time. If this plugin is present, barrel import findings for lucide-react are resolved at the build level. For other libraries without a plugin, use direct imports, and check that the library ships types for the path: older `lucide-react` versions have no typed `icons/*` path.

> **Audit scope (Vite)**: A production build drops the unused exports of a package that declares `"sideEffects": false`, as `lucide-react` does. A barrel import of such a package costs build and dev-server time, not bundle size: report it as **Low** unless the built chunk contains the unused modules.

### 2.2 Conditional Module Loading

**Impact: HIGH** (loads large data only when needed)

Load large data or modules only when a feature is activated.

✅ **Correct** (lazy-load animation frames):

```tsx
function AnimationPlayer({
	enabled,
	setEnabled,
}: {
	enabled: boolean;
	setEnabled: React.Dispatch<React.SetStateAction<boolean>>;
}) {
	const [frames, setFrames] = useState<Frame[] | null>(null);

	useEffect(() => {
		if (enabled && !frames) {
			import('./animation-frames.js')
				.then((mod) => setFrames(mod.frames))
				.catch(() => setEnabled(false));
		}
	}, [enabled, frames, setEnabled]);

	if (!frames) return <Skeleton />;
	return <Canvas frames={frames} />;
}
```

### 2.3 Defer Non-Critical Third-Party Libraries

**Impact: MEDIUM** (loads after the initial render)

Analytics, logging, and error tracking don't block user interaction. Load them after hydration, or in a client SPA after the first render.

❌ **Incorrect** (blocks initial bundle):

```tsx
import { Analytics } from '@vercel/analytics/react';

export default function RootLayout({ children }) {
	return (
		<html>
			<body>
				{children}
				<Analytics /> {/* Blocks initial render */}
			</body>
		</html>
	);
}
```

✅ **Correct** (loads after initial render):

```tsx
import { lazy, Suspense } from 'react';

const Analytics = lazy(() =>
	import('@vercel/analytics/react').then((m) => ({ default: m.Analytics })),
);

function App({ children }: { children: React.ReactNode }) {
	return (
		<>
			{children}
			<Suspense fallback={null}>
				<Analytics /> {/* Loads after initial render */}
			</Suspense>
		</>
	);
}
```

### 2.4 Dynamic Imports for Heavy Components

**Impact: CRITICAL** (directly affects TTI and LCP)

Use `React.lazy()` to lazy-load large components not needed on initial render.

❌ **Incorrect** (Monaco bundles with main chunk ~300KB):

```tsx
import { MonacoEditor } from './monaco-editor';

function CodePanel({ code }: { code: string }) {
	return <MonacoEditor value={code} />;
}
```

✅ **Correct** (Monaco loads on demand):

```tsx
import { lazy, Suspense } from 'react';

const MonacoEditor = lazy(() =>
	import('./monaco-editor').then((m) => ({ default: m.MonacoEditor })),
);

function CodePanel({ code }: { code: string }) {
	return (
		<Suspense fallback={<Skeleton />}>
			<MonacoEditor value={code} />
		</Suspense>
	);
}
```

> **Spernakit note**: Use `React.lazy()` with named export adaptation (`.then(m => ({ default: m.Name }))`), not `next/dynamic`.

> **Common finding, where present**: Recharts (~300KB) is the heaviest dependency in the Spernakit apps that use it; a target without Recharts has no finding here. Chart components in widget/dashboard pages should be lazy-loaded with Suspense rather than statically imported. Follow the existing lazy-load pattern used in analytics pages.

### 2.5 Prefer Statically Analyzable Paths

**Impact: HIGH** (avoids accidental broad bundles and file traces)

> **Skill rule**: `bundle-analyzable-paths`

Build tools work best when import and file-system paths are obvious at build time. If you hide the real path inside a variable or compose it too dynamically, the tool either has to include a broad set of possible files, warn that it cannot analyze the import, or widen file tracing to stay safe.

❌ **Incorrect** (the bundler cannot tell what may be imported):

```typescript
const PAGE_MODULES = {
	home: './pages/home',
	settings: './pages/settings',
} as const;

const Page = await import(PAGE_MODULES[pageName]);
```

✅ **Correct** (use an explicit map of allowed modules):

```typescript
const PAGE_MODULES = {
	home: () => import('./pages/home'),
	settings: () => import('./pages/settings'),
} as const;

const Page = await PAGE_MODULES[pageName]();
```

> **Spernakit note**: Vite handles static analysis for `import()` with literal paths. Avoid dynamic path composition in `import()` calls. For route-based code splitting, use explicit `React.lazy()` imports with literal paths.

### 2.6 Preload Based on User Intent

**Impact: MEDIUM** (reduces perceived latency)

> **Skill rule**: `bundle-preload`

Preload heavy bundles before they're needed to reduce perceived latency.

✅ **Correct** (preload on hover/focus):

```tsx
function EditorButton({ onClick }: { onClick: () => void }) {
	const preload = () => {
		void import('./monaco-editor'); // Preload without blocking
	};

	return (
		<button onMouseEnter={preload} onFocus={preload} onClick={onClick}>
			Open Editor
		</button>
	);
}
```

> **Spernakit note**: Several spernakit apps implement route preloading on hover/focus with deduplication via Set. This pattern reduces perceived navigation latency for code-split routes.

---

## 3. Server-Side Performance

**Impact: HIGH**

Optimizing server-side data fetching and caching eliminates waterfalls and reduces response times.

> **Spernakit note**: Most rules in this section originate from Next.js RSC/Server Actions patterns. **3.1 (Endpoint Auth)**, **3.2 (LRU Caching)**, **3.3 (Parallel Nested Data Fetching)**, **3.4 (Fire-and-Forget Non-Blocking Operations)**, **3.5 (Avoid Shared Module State for Request Data)**, and **3.6 (Hoist Static I/O)** directly apply to spernakit's Elysia backend. The remaining RSC-specific rules (3.7-3.10) are retained for reference when auditing Next.js codebases but are marked as N/A for spernakit.

### 3.1 Authenticate Every Backend Endpoint

**Impact: CRITICAL** (prevents unauthorized access to mutations)

Every API endpoint must verify authentication and authorization. In spernakit, this is handled by Elysia guards; never rely solely on frontend route guards.

> **Skill rule**: `server-auth-actions`, adapted from Server Actions to Elysia guards.

❌ **Incorrect** (no guard):

```typescript
app.delete('/api/users/:id', async ({ params }) => {
	await db.delete(users).where(eq(users.id, params.id)); // Anyone can call this!
	return { success: true };
});
```

✅ **Correct** (guard set as a route option by the auth plugin's macro):

```typescript
const userRoutes = new Elysia({ prefix: '/users' }).use(authPlugin).delete(
	'/:id',
	async ({ params }) => {
		await db.delete(users).where(eq(users.id, params.id));
		return { success: true };
	},
	{ params: t.Object({ id: t.Numeric() }), requireRole: 'ADMIN' },
);
```

### 3.2 Cross-Request LRU Caching

**Impact: HIGH** (caches across requests)

> **Skill rule**: `server-cache-lru`

For frequently accessed data shared across requests, use an LRU cache in backend services.

✅ **Correct** (LRU cache implementation):

```typescript
import { LRUCache } from 'lru-cache';

const cache = new LRUCache<string, User>({
	max: 1000,
	ttl: 5 * 60 * 1000, // 5 minutes
});

export async function getUser(id: number) {
	const key = String(id);
	const cached = cache.get(key);
	if (cached) return cached;

	const [user] = await db.select().from(users).where(eq(users.id, id));
	if (user) cache.set(key, user);
	return user ?? null;
}
```

Every write to the data must evict its entry, and an authorization check must not read a role or session status from such a cache.

### 3.3 Parallel Nested Data Fetching

**Impact: CRITICAL** (eliminates server-side waterfalls)

> **Skill rule**: `server-parallel-nested-fetching`

When fetching nested data in parallel, chain dependent fetches within each item's promise so a slow item doesn't block the rest.

❌ **Incorrect** (a single slow item blocks all nested fetches):

```typescript
const chats = await Promise.all(chatIds.map((id) => getChat(id)));
const chatAuthors = await Promise.all(chats.map((chat) => getUser(chat.authorId)));
```

✅ **Correct** (each item independently chains its own nested fetch):

```typescript
const chatAuthors = await Promise.all(
	chatIds.map((id) => getChat(id).then((chat) => getUser(chat.authorId))),
);
```

> **Spernakit note**: This pattern applies directly to Elysia route handlers and service functions. When batching operations (e.g., fetching dashboard widgets with their data), chain the dependent fetch inside each item's promise rather than awaiting all primary fetches before starting secondary fetches.

### 3.4 Use Fire-and-Forget for Non-Blocking Operations

**Impact: MEDIUM** (faster response times)

> **Skill rule**: `server-after-nonblocking`, adapted from Next.js `after()` to Elysia patterns.

Schedule side effects (logging, analytics, notifications) without blocking the response. In Elysia, return the response immediately and let the side effect run in a fire-and-forget promise. Do not `await` non-critical work that the client doesn't need.

❌ **Incorrect** (blocks response):

```typescript
app.post('/api/orders', async ({ body, user }) => {
	const order = await createOrder(body, user.id);
	await sendConfirmationEmail(order); // Blocks response until email sends
	await trackAnalytics({ event: 'order_created', orderId: order.id }); // Blocks again
	return dataResponse(order);
});
```

✅ **Correct** (response sent immediately):

```typescript
app.post('/api/orders', async ({ body, user }) => {
	const order = await createOrder(body, user.id);

	// Fire-and-forget: do not await
	sendConfirmationEmail(order).catch((err) =>
		logger.error({ err, orderId: order.id }, 'Failed to send confirmation email'),
	);
	trackAnalytics({ event: 'order_created', orderId: order.id }).catch((err) =>
		logger.error({ err }, 'Failed to record analytics'),
	);

	return dataResponse(order);
});
```

> **Important**: Always attach `.catch()` to fire-and-forget promises to prevent unhandled rejection crashes. Use `logger.error()` for observability. A record that must exist, such as a security audit entry, is not a side effect: write it with the operation itself, because unawaited work is lost when the process stops.

### 3.5 Avoid Shared Module State for Request Data

**Impact: CRITICAL** (prevents cross-request data leaks)

> **Skill rule**: `server-no-shared-module-state`

> **Spernakit note**: The source skill frames this for RSC/SSR concurrency, but the hazard applies to **any** long-lived concurrent server process, including Elysia on Bun, which runs a single process serving concurrent requests. Mutating module-scope variables to hold request- or user-scoped data leaks one request's data into another. Hold per-request data in the request context, not at module scope. Module-level state is acceptable only for genuinely shared, immutable, or cache-style data (e.g. an LRU cache keyed by id; see 3.2).

❌ **Incorrect** (module-scope variable leaks across concurrent requests):

```typescript
let currentUser: User | null = null; // Shared across ALL requests

app.get('/api/profile', async ({ headers }) => {
	currentUser = await getUserFromToken(headers.authorization); // Overwritten by concurrent requests
	const settings = await getSettings(currentUser.id); // May read a different user's id
	return { user: currentUser, settings };
});
```

✅ **Correct** (request-scoped state, no module mutation):

```typescript
app.get('/api/profile', async ({ headers }) => {
	const user = await getUserFromToken(headers.authorization); // Local to this request
	const settings = await getSettings(user.id);
	return { user, settings };
});
```

> **Spernakit note**: Use Elysia's `derive`/`resolve` and the request context, never module-scope assignment, for per-request values.

### 3.6 Hoist Static I/O to Module Level

**Impact: HIGH** (avoids repeated file/network I/O per request)

> **Skill rule**: `server-hoist-static-io`

A file that is the same for every request (template, font, logo, fixed configuration) is read once when the module loads, not in the handler.

❌ **Incorrect** (reads the template on every request):

```typescript
app.get('/api/reports/:id', async ({ params }) => {
	const template = await Bun.file('./templates/report.html').text();
	return renderReport(template, params.id);
});
```

✅ **Correct** (reads it once at startup):

```typescript
const template = await Bun.file('./templates/report.html').text();

app.get('/api/reports/:id', ({ params }) => renderReport(template, params.id));
```

Do not hoist data that differs per request or user, files that change while the server runs (use a cache with a TTL), or files too large to keep in memory.

---

### 3.7-3.10 RSC-Only Rules (Next.js Reference)

> **N/A for spernakit**: these rules apply only to Next.js with React Server Components. Retained for reference when auditing Next.js codebases.

| #    | Skill Rule ID              | Rule                              | Summary                                                    |
| ---- | -------------------------- | --------------------------------- | ---------------------------------------------------------- |
| 3.7  | `server-dedup-props`       | Avoid duplicate RSC serialization | RSC deduplicates by reference; transform in client         |
| 3.8  | `server-serialization`     | Minimize RSC→client data          | Only pass fields the client component uses                 |
| 3.9  | `server-parallel-fetching` | Parallel RSC fetching             | Restructure async server components for parallel execution |
| 3.10 | `server-cache-react`       | React.cache() deduplication       | Per-request dedup for auth/DB queries in RSC               |

---

## 4. Client-Side Data Fetching

**Impact: HIGH**

Automatic deduplication and efficient data fetching patterns reduce redundant network requests.

### 4.1 Deduplicate Global Event Listeners

**Impact: LOW** (single listener for N components)

Use centralized event listener management to avoid duplicate listeners.

✅ **Correct** (module-level listener deduplication):

```typescript
const keyCallbacks = new Map<string, Set<() => void>>();

function handleKeydown(e: KeyboardEvent) {
	if (e.metaKey) keyCallbacks.get(e.key)?.forEach((callback) => callback());
}

function useKeyboardShortcut(key: string, callback: () => void) {
	useEffect(() => {
		// The first subscriber attaches the one shared listener
		if (keyCallbacks.size === 0) window.addEventListener('keydown', handleKeydown);
		const callbacks = keyCallbacks.get(key) ?? new Set<() => void>();
		callbacks.add(callback);
		keyCallbacks.set(key, callbacks);

		return () => {
			callbacks.delete(callback);
			if (callbacks.size === 0) keyCallbacks.delete(key);
			if (keyCallbacks.size === 0) window.removeEventListener('keydown', handleKeydown);
		};
	}, [key, callback]);
}
```

### 4.2 Use Passive Event Listeners for Scrolling Performance

**Impact: MEDIUM** (eliminates scroll delay caused by event listeners)

Add `{ passive: true }` to touch and wheel event listeners to enable immediate scrolling.

> **Audit scope**: Not a finding: a listener that calls `preventDefault()` (custom swipe or zoom needs `passive: false`), a `scroll` listener (the event cannot be canceled, so it never blocks scrolling), and `wheel`, `touchstart`, or `touchmove` on `window`, `document`, or `document.body`, which are passive by default. The rule is about listeners on other elements.

❌ **Incorrect**:

```typescript
useEffect(() => {
	const panel = panelRef.current;
	const handleWheel = (e: WheelEvent) => console.log(e.deltaY);
	panel?.addEventListener('wheel', handleWheel); // Blocks scroll
	return () => panel?.removeEventListener('wheel', handleWheel);
}, []);
```

✅ **Correct**:

```typescript
useEffect(() => {
	const panel = panelRef.current;
	const handleWheel = (e: WheelEvent) => console.log(e.deltaY);
	panel?.addEventListener('wheel', handleWheel, { passive: true }); // Non-blocking
	return () => panel?.removeEventListener('wheel', handleWheel);
}, []);
```

### 4.3 Use TanStack Query for Automatic Deduplication

**Impact: MEDIUM-HIGH** (automatic deduplication)

> **Skill rule**: `client-swr-dedup`, adapted from SWR to TanStack Query for spernakit.

TanStack Query enables request deduplication, caching, and revalidation across component instances.

❌ **Incorrect** (no deduplication):

```tsx
function UserList() {
	const [users, setUsers] = useState([]);
	useEffect(() => {
		fetch('/api/users')
			.then((r) => r.json())
			.then(setUsers);
	}, []);
}
```

✅ **Correct** (automatic deduplication):

```tsx
import { useQuery } from '@tanstack/react-query';
import { getUsers } from '../api/users';

function UserList() {
	const { data: users } = useQuery({
		queryKey: ['users'],
		queryFn: getUsers, // Multiple instances share the same request
	});
}
```

> **Note**: The Vercel skill recommends SWR. Spernakit uses TanStack Query exclusively; the deduplication principle is identical.

### 4.4 Version and Minimize localStorage Data

**Impact: MEDIUM** (prevents schema conflicts, reduces storage size)

Add version prefix to keys and store only needed fields.

❌ **Incorrect**:

```typescript
localStorage.setItem('userConfig', JSON.stringify(fullUserObject)); // No version, stores everything
const data = localStorage.getItem('userConfig');
```

✅ **Correct**:

```typescript
const VERSION = 'v2';

function saveConfig(config: { theme: string; language: string }) {
	try {
		localStorage.setItem(`userConfig:${VERSION}`, JSON.stringify(config));
	} catch {
		// Storage blocked by the browser, or quota exceeded
	}
}

function loadConfig() {
	try {
		const data = localStorage.getItem(`userConfig:${VERSION}`);
		return data ? JSON.parse(data) : null;
	} catch {
		return null;
	}
}
```

⚠️ **Always wrap in try-catch**: Access to `localStorage` throws when the browser blocks storage, and `setItem()` also throws when the quota is exceeded.

> **Spernakit note**: A Zustand `persist` store with `version` and `migrate` is versioned, and `partialize` limits what it stores.

### 4.5 TanStack Query Cache Hygiene

**Impact: MEDIUM-HIGH** (prevents stale UI, redundant refetches, and mutation race conditions)

> **Spernakit-specific** (no source skill rule; extends 4.3 for the TanStack Query stack).

Deduplication (4.3) is only half the story; the cache must also be _invalidated and keyed_ correctly. Audit `useQuery`/`useMutation` usage for:

- **Stable, structured query keys**: Keys must be serializable arrays that include every input the query depends on (`['runs', projectId, { status }]`), not interpolated strings. A key that omits a dependency serves stale data across that dimension. Keys are hashed by content, so an inline object is fine; a value that differs on every render (`Date.now()`) fragments the cache.
- **Targeted invalidation after mutations**: On `onSuccess`, invalidate the **specific** affected keys, not the whole cache. Broad `invalidateQueries()` with no key marks every query stale and refetches all active ones at once.
- **Every view of the changed record**: List the other keys that show the same record (detail, list, count, header widget, history) and confirm that the mutation updates or invalidates each. A missed key keeps old data on screen until its `staleTime` runs out; this is a frequent real finding.
- **Result belongs to the current input**: While an input is debounced or `keepPreviousData` is set, the result on screen answers an earlier input. It must not enable a submit or state a fact about the current one (check `isPlaceholderData`, or compare the debounced value with the input).
- **Optimistic-update rollback**: Optimistic `setQueryData` must capture the previous value and restore it in `onError`, and reconcile in `onSettled`. Missing rollback leaves the UI desynced from the server on failure.
- **Explicit `staleTime` for slow/expensive queries**: The default `staleTime: 0` refetches on every mount/focus. Set a deliberate `staleTime` for data that does not change every second.

❌ **Incorrect** (unkeyed broad invalidation, no rollback):

```tsx
const mutation = useMutation({
	mutationFn: updateRun,
	onSuccess: () => queryClient.invalidateQueries(), // Marks the ENTIRE cache stale
});
```

✅ **Correct** (targeted invalidation, optimistic rollback):

```tsx
const mutation = useMutation({
	mutationFn: updateRun,
	onMutate: async (next) => {
		await queryClient.cancelQueries({ queryKey: ['runs', next.projectId] });
		const previous = queryClient.getQueryData(['runs', next.projectId]);
		queryClient.setQueryData(['runs', next.projectId], (old) => applyOptimistic(old, next));
		return { previous };
	},
	onError: (_err, next, ctx) => queryClient.setQueryData(['runs', next.projectId], ctx?.previous), // Rollback
	onSettled: (_data, _err, next) =>
		queryClient.invalidateQueries({ queryKey: ['runs', next.projectId] }), // Targeted reconcile
});
```

---

## 5. Re-render Optimization

**Impact: MEDIUM**

Reducing unnecessary re-renders minimizes wasted computation and improves UI responsiveness.

> **Spernakit note**: All spernakit apps use Zustand for client state. Use selectors to subscribe to specific state slices (`useStore(state => state.field)`) rather than the entire store (`useStore()`), which subscribes to all state changes. A selector that builds a new object or array on each call needs `useShallow`; in Zustand 5 it otherwise re-renders without end. React Compiler handles most memoization automatically; see [React Compiler Impact](#react-compiler-impact) for which rules become informational-only.

### 5.1 Defer State Reads to Usage Point

**Impact: MEDIUM** (avoids unnecessary subscriptions)

Don't subscribe to dynamic state if you only read it inside callbacks.

❌ **Incorrect** (subscribes to all searchParams changes):

```tsx
function ShareButton({ chatId }: { chatId: string }) {
	const [searchParams] = useSearchParams();

	const handleShare = () => {
		const ref = searchParams.get('ref');
		shareChat(chatId, { ref });
	};

	return <button onClick={handleShare}>Share</button>;
}
```

✅ **Correct** (reads on demand, no subscription):

```tsx
function ShareButton({ chatId }: { chatId: string }) {
	const handleShare = () => {
		const params = new URLSearchParams(window.location.search);
		const ref = params.get('ref');
		shareChat(chatId, { ref });
	};

	return <button onClick={handleShare}>Share</button>;
}
```

### 5.2 Extract to Memoized Components

**Impact: MEDIUM** (enables early returns)

Extract expensive work into memoized components to enable early returns before computation.

❌ **Incorrect** (computes avatar even when loading):

```tsx
function Profile({ user, loading }: Props) {
	const avatar = useMemo(() => {
		const id = computeAvatarId(user);
		return <Avatar id={id} />;
	}, [user]);

	if (loading) return <Skeleton />;
	return <div>{avatar}</div>;
}
```

✅ **Correct** (skips computation when loading):

```tsx
const UserAvatar = memo(function UserAvatar({ user }: { user: User }) {
	const id = useMemo(() => computeAvatarId(user), [user]);
	return <Avatar id={id} />;
});

function Profile({ user, loading }: Props) {
	if (loading) return <Skeleton />;
	return (
		<div>
			<UserAvatar user={user} />
		</div>
	);
}
```

> **Note**: If React Compiler is verified compiling (see [React Compiler Impact](#react-compiler-impact)), manual memoization is handled automatically, and the early return only has to stand above the expensive work. **Suppress** this rule in compiler-enabled projects; only flag if the component uses `'use no memo'` or has a profiled, measurable hot path the compiler failed to optimize.

### 5.3 Narrow Effect Dependencies

**Impact: LOW** (minimizes effect re-runs)

Specify primitive dependencies instead of objects to minimize effect re-runs.

❌ **Incorrect** (re-runs on any user field change):

```tsx
useEffect(() => {
	console.log(user.id);
}, [user]); // Re-runs when ANY user field changes
```

✅ **Correct** (re-runs only when id changes):

```tsx
useEffect(() => {
	console.log(user.id);
}, [user.id]); // Re-runs only when id changes
```

The object returned by `useQuery` is new on every render, and `dataUpdatedAt` changes on every refetch. Depend on `data` or a field of it: TanStack Query keeps that reference while the content is unchanged.

### 5.4 Subscribe to Derived State

**Impact: MEDIUM** (reduces re-render frequency)

Subscribe to derived boolean state instead of continuous values to reduce re-render frequency.

❌ **Incorrect** (re-renders on every pixel change):

```tsx
function Sidebar() {
	const width = useWindowWidth(); // Updates continuously
	const isMobile = width < 768;
	return <nav className={isMobile ? 'mobile' : 'desktop'} />;
}
```

✅ **Correct** (re-renders only when boolean changes):

```tsx
function Sidebar() {
	const isMobile = useMediaQuery('(max-width: 767px)'); // Only updates on boolean change
	return <nav className={isMobile ? 'mobile' : 'desktop'} />;
}
```

### 5.5 Use Functional setState Updates

**Impact: MEDIUM** (prevents stale closures)

Use functional update form when updating state based on current state value. React Compiler does not replace this rule: a callback still sees the state of the render that created it.

❌ **Incorrect** (loses items added while the request ran):

```tsx
function TodoList() {
	const [items, setItems] = useState(initialItems);

	const addItem = async (draft: Draft) => {
		const saved = await saveItem(draft);
		setItems([...items, saved]); // `items` is from the render that started the call
	};

	return <ItemsEditor items={items} onAdd={addItem} />;
}
```

✅ **Correct** (always uses the latest state):

```tsx
function TodoList() {
	const [items, setItems] = useState(initialItems);

	const addItem = async (draft: Draft) => {
		const saved = await saveItem(draft);
		setItems((curr) => [...curr, saved]);
	};

	return <ItemsEditor items={items} onAdd={addItem} />;
}
```

Where the compiler is not running, the functional form also lets `useCallback` drop the state from its dependencies.

### 5.6 Use Lazy State Initialization

**Impact: MEDIUM** (wasted computation on every render)

Pass a function to `useState` for expensive initial values.

❌ **Incorrect** (runs on every render):

```tsx
function UserProfile() {
	const [settings, setSettings] = useState(
		JSON.parse(localStorage.getItem('settings') || '{}'), // Parses on every render
	);
	return <SettingsForm settings={settings} onChange={setSettings} />;
}
```

✅ **Correct** (runs only once):

```tsx
function UserProfile() {
	const [settings, setSettings] = useState(() => {
		const stored = localStorage.getItem('settings');
		return stored ? JSON.parse(stored) : {}; // Parses only on initial render
	});
	return <SettingsForm settings={settings} onChange={setSettings} />;
}
```

### 5.7 Use Transitions for Non-Urgent Updates

**Impact: MEDIUM** (maintains UI responsiveness)

Mark frequent, non-urgent state updates as transitions to maintain UI responsiveness.

❌ **Incorrect** (blocks UI on every scroll):

```tsx
function ScrollTracker() {
	const [scrollY, setScrollY] = useState(0);
	useEffect(() => {
		const handler = () => setScrollY(window.scrollY);
		window.addEventListener('scroll', handler, { passive: true });
		return () => window.removeEventListener('scroll', handler);
	}, []);
}
```

✅ **Correct** (non-blocking updates):

```tsx
import { startTransition } from 'react';

function ScrollTracker() {
	const [scrollY, setScrollY] = useState(0);
	useEffect(() => {
		const handler = () => startTransition(() => setScrollY(window.scrollY));
		window.addEventListener('scroll', handler, { passive: true });
		return () => window.removeEventListener('scroll', handler);
	}, []);
}
```

### 5.8 Hoist Default Non-Primitive Props

**Impact: MEDIUM** (restores memoization by using a constant for default value)

> **Skill rule**: `rerender-memo-with-default-value`

When a memoized component has a default value for a non-primitive optional parameter, calling without that prop breaks memoization (new instance every render).

❌ **Incorrect** (onClick has different value on every render):

```tsx
const UserAvatar = memo(function UserAvatar({ onClick = () => {} }: { onClick?: () => void }) {
	// ...
});

<UserAvatar />; // Memoization broken - new function each render
```

✅ **Correct** (stable default value):

```tsx
const NOOP = () => {};

const UserAvatar = memo(function UserAvatar({ onClick = NOOP }: { onClick?: () => void }) {
	// ...
});

<UserAvatar />; // Memoization works
```

> **Note**: If React Compiler is verified compiling (see [React Compiler Impact](#react-compiler-impact)), this is handled automatically. **Suppress** this rule in compiler-enabled projects; only flag if the component uses `'use no memo'` or has a profiled, measurable hot path.

### 5.9 Derive State During Render, Not in Effects

**Impact: MEDIUM** (avoids redundant renders and state drift)

> **Skill rule**: `rerender-derived-state-no-effect`

If a value can be computed from current props/state, derive it during render. Do not store it in state or update it via useEffect.

❌ **Incorrect** (redundant state and effect):

```tsx
function Form() {
	const [firstName, setFirstName] = useState('First');
	const [lastName, setLastName] = useState('Last');
	const [fullName, setFullName] = useState('');

	useEffect(() => {
		setFullName(firstName + ' ' + lastName);
	}, [firstName, lastName]); // Extra render cycle for derived value

	return <p>{fullName}</p>;
}
```

✅ **Correct** (derive during render):

```tsx
function Form() {
	const [firstName, setFirstName] = useState('First');
	const [lastName, setLastName] = useState('Last');
	const fullName = firstName + ' ' + lastName; // Computed inline

	return <p>{fullName}</p>;
}
```

### 5.10 Avoid useMemo for Simple Primitive Expressions

**Impact: LOW-MEDIUM** (removes overhead of useMemo itself)

> **Skill rule**: `rerender-simple-expression-in-memo`

When an expression is simple and returns a primitive (boolean, number, string), `useMemo` overhead exceeds the computation cost.

❌ **Incorrect** (useMemo overhead > expression cost):

```tsx
function Header({ user, notifications }: Props) {
	const isLoading = useMemo(() => {
		return user.isLoading || notifications.isLoading;
	}, [user.isLoading, notifications.isLoading]);

	if (isLoading) return <Skeleton />;
}
```

✅ **Correct** (direct computation):

```tsx
function Header({ user, notifications }: Props) {
	const isLoading = user.isLoading || notifications.isLoading;

	if (isLoading) return <Skeleton />;
}
```

> **Note**: If React Compiler is verified compiling (see [React Compiler Impact](#react-compiler-impact)), it skips memoization for trivial expressions automatically. **Suppress** this rule in compiler-enabled projects; only flag if the component uses `'use no memo'` or has a profiled, measurable hot path.

### 5.11 Put Interaction Logic in Event Handlers

**Impact: MEDIUM** (avoids effect re-runs and duplicate side effects)

> **Skill rule**: `rerender-move-effect-to-event`

If a side effect is triggered by a specific user action, run it in the event handler. Don't model actions as state + effect.

❌ **Incorrect** (event modeled as state + effect):

```tsx
function Form() {
	const [submitted, setSubmitted] = useState(false);
	const theme = use(ThemeContext);

	useEffect(() => {
		if (submitted) {
			post('/api/register');
			showToast('Registered', theme);
		}
	}, [submitted, theme]); // Re-runs when theme changes too!

	return <button onClick={() => setSubmitted(true)}>Submit</button>;
}
```

✅ **Correct** (do it in the handler):

```tsx
function Form() {
	const theme = use(ThemeContext);

	function handleSubmit() {
		post('/api/register');
		showToast('Registered', theme);
	}

	return <button onClick={handleSubmit}>Submit</button>;
}
```

### 5.12 Use Refs for Transient Frequent Values

**Impact: MEDIUM** (avoids unnecessary re-renders on frequent updates)

> **Skill rule**: `rerender-use-ref-transient-values`

When a value changes frequently and you don't need re-renders on every update (mouse position, intervals, transient flags), use `useRef` instead of `useState`.

❌ **Incorrect** (re-renders on every mouse move):

```tsx
function Tracker() {
	const [lastX, setLastX] = useState(0);

	useEffect(() => {
		const onMove = (e: MouseEvent) => setLastX(e.clientX);
		window.addEventListener('mousemove', onMove);
		return () => window.removeEventListener('mousemove', onMove);
	}, []);

	return <div style={{ left: lastX }} />;
}
```

✅ **Correct** (no re-render, direct DOM update):

```tsx
function Tracker() {
	const lastXRef = useRef(0);
	const dotRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const onMove = (e: MouseEvent) => {
			lastXRef.current = e.clientX;
			if (dotRef.current) {
				dotRef.current.style.transform = `translateX(${e.clientX}px)`;
			}
		};
		window.addEventListener('mousemove', onMove);
		return () => window.removeEventListener('mousemove', onMove);
	}, []);

	return <div ref={dotRef} style={{ transform: 'translateX(0px)' }} />;
}
```

### 5.13 Don't Define Components Inside Components

**Impact: HIGH** (prevents remount on every render)

> **Skill rule**: `rerender-no-inline-components`

Defining a component inside another component creates a new component type on every render. React sees a different component each time and fully remounts it, destroying all state and DOM.

**Warning signs**: Input fields lose focus on every keystroke, animations restart unexpectedly, `useEffect` cleanup/setup runs on every parent render, scroll position resets.

❌ **Incorrect** (remounts on every render):

```tsx
function UserProfile({ user, theme }) {
	// Defined inside to access `theme` - BAD
	const Avatar = () => (
		<img src={user.avatarUrl} className={theme === 'dark' ? 'avatar-dark' : 'avatar-light'} />
	);

	const Stats = () => (
		<div>
			<span>{user.followers} followers</span>
			<span>{user.posts} posts</span>
		</div>
	);

	return (
		<div>
			<Avatar />
			<Stats />
		</div>
	);
}
```

✅ **Correct** (pass props instead):

```tsx
function Avatar({ src, theme }: { src: string; theme: string }) {
	return <img src={src} className={theme === 'dark' ? 'avatar-dark' : 'avatar-light'} />;
}

function Stats({ followers, posts }: { followers: number; posts: number }) {
	return (
		<div>
			<span>{followers} followers</span>
			<span>{posts} posts</span>
		</div>
	);
}

function UserProfile({ user, theme }) {
	return (
		<div>
			<Avatar src={user.avatarUrl} theme={theme} />
			<Stats followers={user.followers} posts={user.posts} />
		</div>
	);
}
```

### 5.14 Split Combined Hook Computations

**Impact: MEDIUM** (avoids recomputing independent steps)

> **Skill rule**: `rerender-split-combined-hooks`

When a hook contains multiple independent tasks with different dependencies, split them into separate hooks. A combined hook reruns all tasks when any dependency changes.

❌ **Incorrect** (changing `sortOrder` recomputes filtering):

```tsx
const sortedProducts = useMemo(() => {
	const filtered = products.filter((p) => p.category === category);
	const sorted = filtered.toSorted((a, b) =>
		sortOrder === 'asc' ? a.price - b.price : b.price - a.price,
	);
	return sorted;
}, [products, category, sortOrder]);
```

✅ **Correct** (filtering only recomputes when products or category change):

```tsx
const filteredProducts = useMemo(
	() => products.filter((p) => p.category === category),
	[products, category],
);

const sortedProducts = useMemo(
	() =>
		filteredProducts.toSorted((a, b) =>
			sortOrder === 'asc' ? a.price - b.price : b.price - a.price,
		),
	[filteredProducts, sortOrder],
);
```

This also applies to `useEffect`: split unrelated side effects into separate hooks:

```tsx
// Instead of one effect with [pathname, pageTitle]
useEffect(() => {
	analytics.trackPageView(pathname);
}, [pathname]);

useEffect(() => {
	document.title = `${pageTitle} | My App`;
}, [pageTitle]);
```

> **Note**: React Compiler does not replace this rule. It can memoize a chain such as `filter` then `toSorted` as **one** step, because it cannot know that the second call leaves the first result alone, and it never splits an effect. In compiler-enabled projects, flag a combined **computation** only with a profiled, measurable cost (move the expensive step into its own component or hook, or use `useMemo`); flag an **effect** that mixes unrelated work in every project.

### 5.15 Use useDeferredValue for Expensive Derived Renders

**Impact: MEDIUM** (keeps input responsive during heavy computation)

> **Skill rule**: `rerender-use-deferred-value`

When user input triggers expensive computations or renders, use `useDeferredValue` to keep the input responsive. The deferred value lags behind, allowing React to prioritize the input update.

❌ **Incorrect** (input feels laggy while filtering):

```tsx
function Search({ items }: { items: Item[] }) {
	const [query, setQuery] = useState('');
	const filtered = items.filter((item) => fuzzyMatch(item, query));

	return (
		<>
			<input value={query} onChange={(e) => setQuery(e.target.value)} />
			<ResultsList results={filtered} />
		</>
	);
}
```

✅ **Correct** (input stays snappy, results render when ready):

```tsx
function Search({ items }: { items: Item[] }) {
	const [query, setQuery] = useState('');
	const deferredQuery = useDeferredValue(query);
	const filtered = useMemo(
		() => items.filter((item) => fuzzyMatch(item, deferredQuery)),
		[items, deferredQuery],
	);
	const isStale = query !== deferredQuery;

	return (
		<>
			<input value={query} onChange={(e) => setQuery(e.target.value)} />
			<div style={{ opacity: isStale ? 0.7 : 1 }}>
				<ResultsList results={filtered} />
			</div>
		</>
	);
}
```

**When to use**: Filtering/searching large lists, expensive visualizations reacting to input, any derived state that causes noticeable render delays. Without React Compiler, the computation needs `useMemo` with the deferred value as dependency, or it still runs on every render; where the compiler is verified compiling, write it without `useMemo`.

**Not a debounce**: A deferred value in a query key still sends a request for each keystroke. Debounce the value to reduce requests.

---

## 6. Rendering Performance

**Impact: MEDIUM**

Optimizing rendering process reduces work browser needs to do.

### 6.1 Animate SVG Wrapper Instead of SVG Element

**Impact: LOW** (enables hardware acceleration)

Many browsers don't have hardware acceleration for CSS3 animations on SVG elements. Wrap SVG in a `<div>`.

❌ **Incorrect** (no hardware acceleration):

```tsx
function LoadingSpinner() {
	return (
		<svg className="animate-spin" width="24" height="24" viewBox="0 0 24 24">
			<circle cx="12" cy="12" r="10" stroke="currentColor" />
		</svg>
	);
}
```

✅ **Correct** (hardware accelerated):

```tsx
function LoadingSpinner() {
	return (
		<div className="animate-spin">
			{' '}
			{/* Animate wrapper instead */}
			<svg width="24" height="24" viewBox="0 0 24 24">
				<circle cx="12" cy="12" r="10" stroke="currentColor" />
			</svg>
		</div>
	);
}
```

### 6.2 CSS content-visibility for Long Lists

**Impact: HIGH** (faster initial render)

Apply `content-visibility: auto` to defer off-screen rendering.

✅ **Correct**:

```css
.message-item {
	content-visibility: auto;
	contain-intrinsic-size: 0 80px;
}
```

For 1000 messages, browser skips layout/paint for ~990 off-screen items (10× faster initial render). Paged and virtualized lists do not render those items and need nothing here.

### 6.3 Hoist Static JSX Elements

**Impact: LOW** (avoids re-creation)

Extract static JSX outside components to avoid re-creation.

❌ **Incorrect** (recreates element every render):

```tsx
function Container() {
	return <div>{loading && <div className="h-20 animate-pulse bg-gray-200" />}</div>;
}
```

✅ **Correct** (reuses same element):

```tsx
const loadingSkeleton = <div className="h-20 animate-pulse bg-gray-200" />;

function Container() {
	return <div>{loading && loadingSkeleton}</div>;
}
```

> **Note**: If React Compiler is verified compiling (see [React Compiler Impact](#react-compiler-impact)), the compiler automatically caches static JSX elements. **Suppress** this rule in compiler-enabled projects; only flag if the component uses `'use no memo'`.

### 6.4 Optimize SVG Precision

**Impact: LOW** (reduces file size)

Reduce SVG coordinate precision to decrease file size.

❌ **Incorrect** (excessive precision):

```svg
<path d="M 10.293847 20.847362 L 30.938472 40.192837" />
```

✅ **Correct** (1 decimal place):

```svg
<path d="M 10.3 20.8 L 30.9 40.2" />
```

Automate with SVGO:

```bash
bunx svgo --precision=1 --multipass icon.svg
```

### 6.5 Prevent Theme Flash on Initial Load

**Impact: MEDIUM** (avoids visual flicker)

When rendering content that depends on client-side storage (e.g., theme preference), run a synchronous inline script that updates the DOM before React renders. This originates from SSR hydration mismatch prevention but applies equally to client SPAs for theme initialization. In a client SPA the script belongs in `index.html`: a `<script>` that a component renders on the client never executes.

❌ **Incorrect** (visual flickering):

```tsx
function ThemeWrapper({ children }: { children: ReactNode }) {
	const [theme, setTheme] = useState('light');

	useEffect(() => {
		const stored = localStorage.getItem('theme');
		if (stored) setTheme(stored); // Runs after the first paint - causes flash
	}, []);

	return <div className={theme}>{children}</div>;
}
```

✅ **Correct** (in `index.html`, before the module script):

```html
<script>
	try {
		const saved = localStorage.getItem('theme');
		const isDark = saved
			? saved === 'dark'
			: matchMedia('(prefers-color-scheme: dark)').matches;
		document.documentElement.classList.toggle('dark', isDark);
	} catch {}
</script>
```

Check three things: the first visit without a saved choice follows the system setting, the script reads the same storage key and shape as the store, and a Content Security Policy without `'unsafe-inline'` carries the script's current hash.

### 6.6 Use Activity Component for Show/Hide

**Impact: MEDIUM** (preserves component state)

Use React's `<Activity>` to preserve hidden component state instead of unmounting. Flag a plain conditional only where losing the state or rebuilding an expensive subtree is a real cost.

> **Spernakit note**: `<Activity>` is stable since React 19.2. It takes a `mode="visible" | "hidden"`
> prop: a `hidden` Activity hides its children with `display: none` and cleans up their effects but
> preserves component state and DOM, so reopening it restores the prior state without a remount.
> A panel hidden only with CSS keeps its effects, polling, and requests running; report that where
> the panel does such work unseen.

❌ **Incorrect** (unmounts and loses state):

```tsx
function Panel({ show }: { show: boolean }) {
	if (!show) return null; // Component unmounts, state lost
	return <div>Content</div>;
}
```

✅ **Correct** (preserves state):

```tsx
import { Activity } from 'react'; // Stable in React 19.2+

function Panel({ show }: { show: boolean }) {
	return (
		<Activity mode={show ? 'visible' : 'hidden'}>
			<div>Content</div> {/* State preserved when hidden */}
		</Activity>
	);
}
```

### 6.7 Use Explicit Conditional Rendering

**Impact: MEDIUM** (prevents rendering `0` or `NaN`)

Use ternary operators (`? :`) instead of `&&` for conditional rendering when the condition can be `0`, `NaN`, or other falsy values that React will render as text.

❌ **Incorrect** (renders `"0"` when count is 0):

```tsx
function Badge({ count }: { count: number }) {
	return <div>{count && <span className="badge">{count}</span>}</div>;
}

// When count = 0, renders: <div>0</div>
// When count = 5, renders: <div><span class="badge">5</span></div>
```

✅ **Correct** (renders nothing when count is 0):

```tsx
function Badge({ count }: { count: number }) {
	return <div>{count > 0 ? <span className="badge">{count}</span> : null}</div>;
}

// When count = 0, renders: <div></div>
// When count = 5, renders: <div><span class="badge">5</span></div>
```

### 6.8 Prefer useTransition Over Manual Loading States

**Impact: LOW** (reduces re-renders, improves code clarity)

> **Skill rule**: `rendering-usetransition-loading`

Use `useTransition` instead of manual `useState` for loading states. Provides built-in `isPending` and automatic transition management.

> **Spernakit note**: Server state belongs in TanStack Query, whose `isPending`/`isFetching` already replace a manual flag, and whose key keeps a late answer from overwriting a newer one; a hand-written transition does not. For form submissions use `useActionState` (result and pending state) and, where the outcome is shown early, `useOptimistic`.

❌ **Incorrect** (manual loading state):

```tsx
function SearchResults() {
	const [results, setResults] = useState([]);
	const [isLoading, setIsLoading] = useState(false);

	const handleSearch = async (value: string) => {
		setIsLoading(true);
		const data = await fetchResults(value);
		setResults(data);
		setIsLoading(false); // Must remember to reset; not resilient to errors
	};

	return (
		<>
			<input onChange={(e) => handleSearch(e.target.value)} />
			{isLoading && <Spinner />}
			<ResultsList results={results} />
		</>
	);
}
```

✅ **Correct** (useTransition with built-in pending):

```tsx
import { useTransition, useState } from 'react';

function SearchResults() {
	const [results, setResults] = useState<Result[]>([]);
	const [isPending, startTransition] = useTransition();

	const handleSearch = (value: string) => {
		startTransition(async () => {
			const data = await fetchResults(value);
			startTransition(() => setResults(data)); // After `await`, wrap the update again
		});
	};

	return (
		<>
			<input onChange={(e) => handleSearch(e.target.value)} />
			{isPending && <Spinner />}
			<ResultsList results={results} />
		</>
	);
}
```

### 6.9 Use React DOM Resource Hints

**Impact: HIGH** (reduces load time for critical resources)

> **Skill rule**: `rendering-resource-hints`

React DOM provides APIs to hint the browser about resources it will need, starting loading before the client even needs them.

| API             | Use case                                    |
| --------------- | ------------------------------------------- |
| `prefetchDNS`   | Third-party domains you'll connect to later |
| `preconnect`    | APIs or CDNs you'll fetch from immediately  |
| `preload`       | Critical resources needed for current page  |
| `preloadModule` | JS modules for likely next navigation       |
| `preinit`       | Stylesheets/scripts that must execute early |
| `preinitModule` | ES modules that must execute early          |

✅ **Correct** (preconnect to APIs, preload critical resources):

```tsx
import { preconnect, prefetchDNS, preload } from 'react-dom';

function App() {
	prefetchDNS('https://analytics.example.com');
	preconnect('https://api.example.com');
	preload('/fonts/inter.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });

	return <main>{/* content */}</main>;
}
```

> **Spernakit note**: In a client SPA these calls run only after the bundle has loaded, so a resource needed for the first paint is hinted with `<link>` in `index.html`. For a code-split route do not pass a path to `preloadModule`: Vite's chunk names carry a hash. Call the route's `import()` on hover or focus instead (2.6).

### 6.10 Use defer or async on Script Tags

**Impact: HIGH** (eliminates render-blocking)

> **Skill rule**: `rendering-script-defer-async`

Script tags without `defer` or `async` block HTML parsing while the script downloads and executes. This delays First Contentful Paint and Time to Interactive.

- **`defer`**: Downloads in parallel, executes after HTML parsing completes, maintains execution order
- **`async`**: Downloads in parallel, executes immediately when ready, no guaranteed order

Use `defer` for scripts that depend on DOM or other scripts. Use `async` for independent scripts like analytics.

❌ **Incorrect** (blocks rendering):

```html
<head>
	<script src="https://example.com/analytics.js"></script>
	<script src="/scripts/utils.js"></script>
</head>
```

✅ **Correct** (non-blocking):

```html
<head>
	<!-- Independent script - use async -->
	<script async src="https://example.com/analytics.js"></script>
	<!-- DOM-dependent script - use defer -->
	<script defer src="/scripts/utils.js"></script>
</head>
```

> **Spernakit note**: Vite handles script injection for your app bundle automatically, and `type="module"` scripts are deferred by default. This rule applies to any third-party scripts loaded via `<script>` tags in `index.html` or injected dynamically. An inline script that must run before the first paint (6.5) is meant to block.

---

## 7. JavaScript Performance

**Impact: MEDIUM**

JavaScript micro-optimizations can add up in performance-critical code paths.

### 7.1 Avoid Layout Thrashing

**Impact: MEDIUM** (prevents forced synchronous layouts and reduces performance bottlenecks)

Avoid interleaving style writes with layout reads. When you read a layout property (like `offsetWidth`, `getBoundingClientRect()`, or `getComputedStyle()`) between style changes, the browser is forced to trigger a synchronous reflow.

❌ **Incorrect** (interleaved reads and writes force reflows):

```typescript
function layoutThrashing(element: HTMLElement) {
	element.style.width = '100px';
	const width = element.offsetWidth; // Forces reflow
	element.style.height = '200px';
	const height = element.offsetHeight; // Forces another reflow
}
```

✅ **Correct** (batch writes, then read once):

```typescript
function updateElementStyles(element: HTMLElement) {
	// Batch all writes together
	element.style.width = '100px';
	element.style.height = '200px';
	element.style.backgroundColor = 'blue';
	element.style.border = '1px solid black';

	// Read after all writes are done (single reflow)
	const { width, height } = element.getBoundingClientRect();
}
```

✅ **Better** (use CSS classes):

```tsx
function Box({ isHighlighted }: { isHighlighted: boolean }) {
	return <div className={isHighlighted ? 'highlighted-box' : ''}>Content</div>;
}
```

Prefer CSS classes over inline styles when possible. CSS files are cached by the browser, and classes provide better separation of concerns and are easier to maintain.

### 7.2 Build Index Maps for Repeated Lookups

**Impact: LOW-MEDIUM** (O(1) lookup instead of O(n))

Build index maps for repeated lookups in arrays.

❌ **Incorrect** (O(n) lookup per iteration):

```typescript
for (const item of items) {
	const user = users.find((u) => u.id === item.userId); // O(n) per item
	console.log(user?.name);
}
```

✅ **Correct** (O(1) lookup):

```typescript
const userMap = new Map(users.map((u) => [u.id, u])); // O(n) once

for (const item of items) {
	const user = userMap.get(item.userId); // O(1) per item
	console.log(user?.name);
}
```

### 7.3 Cache Property Access in Loops

**Impact: LOW** (reduces repeated property lookups)

Cache repeated property access in loops.

❌ **Incorrect**:

```typescript
for (let i = 0; i < array.length; i++) {
	for (let j = 0; j < array[i].nested.length; j++) {
		console.log(array[i].nested[j]);
	}
}
```

✅ **Correct**:

```typescript
for (let i = 0; i < array.length; i++) {
	const nested = array[i].nested; // Cache once
	for (let j = 0; j < nested.length; j++) {
		console.log(nested[j]);
	}
}
```

### 7.4 Cache Repeated Function Calls

**Impact: MEDIUM** (avoids redundant computation)

Use a module-level Map when an expensive function is called many times with the same inputs. React Compiler does not do this: it does not share results between components or calls.

❌ **Incorrect**:

```tsx
function ProjectList({ projects }: { projects: Project[] }) {
	// slugify() runs again for every repeated name
	return projects.map((p) => <ProjectCard key={p.id} slug={slugify(p.name)} />);
}
```

✅ **Correct**:

```tsx
const slugCache = new Map<string, string>();

function cachedSlugify(text: string): string {
	let slug = slugCache.get(text);
	if (slug === undefined) {
		slug = slugify(text);
		slugCache.set(text, slug);
	}
	return slug;
}

function ProjectList({ projects }: { projects: Project[] }) {
	return projects.map((p) => <ProjectCard key={p.id} slug={cachedSlugify(p.name)} />);
}
```

Such a cache never shrinks: use it only where the set of inputs is small, and only for a measured cost.

### 7.5 Cache Storage API Calls

**Impact: LOW-MEDIUM** (reduces synchronous I/O)

Cache localStorage/sessionStorage reads in hot code paths.

❌ **Incorrect**:

```typescript
function getTheme() {
	return localStorage.getItem('theme') ?? 'light'; // Synchronous I/O on every call
}
```

✅ **Correct**:

```typescript
let cachedTheme: string | null = null;

function getTheme() {
	cachedTheme ??= localStorage.getItem('theme') ?? 'light';
	return cachedTheme;
}

function setTheme(theme: string) {
	localStorage.setItem('theme', theme);
	cachedTheme = theme; // Keep the cache in sync
}

window.addEventListener('storage', () => {
	cachedTheme = null; // Another tab changed it
});
```

### 7.6 Combine Multiple Array Iterations

**Impact: LOW-MEDIUM** (reduces iteration overhead)

Combine multiple passes over arrays into a single iteration.

❌ **Incorrect** (3 iterations):

```typescript
const active = items.filter((item) => item.active);
const processed = active.map((item) => processItem(item));
const validated = processed.filter((item) => item.isValid);
```

✅ **Correct** (1 iteration):

```typescript
const result = [];
for (const item of items) {
	if (!item.active) continue;
	const processed = processItem(item);
	if (processed.isValid) {
		result.push(processed);
	}
}
```

### 7.7 Early Length Check for Array Comparisons

**Impact: LOW** (fast-fail optimization)

Check array lengths before an expensive comparison (sorting, deep equality, serialization).

❌ **Incorrect**:

```typescript
function hasChanges(current: string[], original: string[]) {
	return current.toSorted().join() !== original.toSorted().join(); // Always sorts both
}
```

✅ **Correct**:

```typescript
function hasChanges(current: string[], original: string[]) {
	if (current.length !== original.length) return true; // Fast exit
	const sortedOriginal = original.toSorted();
	return current.toSorted().some((item, i) => item !== sortedOriginal[i]);
}
```

### 7.8 Early Return from Functions

**Impact: LOW** (avoids unnecessary computation)

Return as soon as the result is known instead of finishing the loop.

❌ **Incorrect**:

```typescript
function findFirstError(users: User[]) {
	let error: string | null = null;
	for (const user of users) {
		if (!error && !user.email) error = 'Email required'; // Keeps checking the rest
	}
	return error;
}
```

✅ **Correct**:

```typescript
function findFirstError(users: User[]) {
	for (const user of users) {
		if (!user.email) return 'Email required';
	}
	return null;
}
```

### 7.9 Hoist RegExp Creation

**Impact: LOW** (reduces repeated regex compilation)

Create regex patterns outside loops or memoize them.

❌ **Incorrect**:

```typescript
function validateEmails(emails: string[]) {
	return emails.filter((email) => {
		const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; // Compiled on every iteration
		return regex.test(email);
	});
}
```

✅ **Correct**:

```typescript
function validateEmails(emails: string[]) {
	const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; // Compiled once
	return emails.filter((email) => emailRegex.test(email));
}
```

### 7.10 Use Loop for Min/Max Instead of Sort

**Impact: LOW** (O(n) instead of O(n log n))

Use a loop for min/max instead of sorting entire array. `Math.min(...numbers)` is fine for small arrays; a very large one exceeds the argument limit and throws.

❌ **Incorrect** (O(n log n)):

```typescript
const sorted = numbers.toSorted((a, b) => a - b);
const min = sorted[0];
const max = sorted.at(-1);
```

✅ **Correct** (O(n)):

```typescript
let min = Infinity;
let max = -Infinity;
for (const num of numbers) {
	if (num < min) min = num;
	if (num > max) max = num;
}
```

### 7.11 Use Set/Map for O(1) Lookups

**Impact: LOW-MEDIUM** (O(1) instead of O(n))

Use Set for repeated membership testing, Map for key-value lookups. For a single check, `includes()` is cheaper than building a Set.

❌ **Incorrect** (O(n) per item):

```typescript
const visible = items.filter((item) => allowedIds.includes(item.id));
```

✅ **Correct** (O(1) per item):

```typescript
const allowed = new Set(allowedIds); // Built once, outside the loop
const visible = items.filter((item) => allowed.has(item.id));
```

### 7.12 Use toSorted() Instead of sort() for Immutability

**Impact: MEDIUM** (prevents mutation bugs in React state)

Use `toSorted()` for immutable operations instead of mutating with `sort()`. Sorting props, state, or cached query data in place is a bug, not only a cost; on an array the function itself created, `sort()` is fine.

❌ **Incorrect** (mutates original):

```typescript
const sorted = items.sort((a, b) => a.id - b.id); // Mutates items
```

✅ **Correct** (immutable):

```typescript
const sorted = items.toSorted((a, b) => a.id - b.id); // Returns new sorted array
```

### 7.13 Use flatMap to Map and Filter in One Pass

**Impact: LOW-MEDIUM** (eliminates intermediate array)

> **Skill rule**: `js-flatmap-filter`

Chaining `.map().filter(Boolean)` creates an intermediate array and iterates twice. Use `.flatMap()` to transform and filter in a single pass.

❌ **Incorrect** (2 iterations, intermediate array):

```typescript
const userNames = users.map((user) => (user.isActive ? user.name : null)).filter(Boolean);
```

✅ **Correct** (1 iteration, no intermediate array):

```typescript
const userNames = users.flatMap((user) => (user.isActive ? [user.name] : []));
```

**When to use**: Transforming items while filtering some out, conditional mapping where some inputs produce no output, parsing/validating where invalid inputs should be skipped.

### 7.14 Defer Non-Critical Work with requestIdleCallback

**Impact: MEDIUM** (keeps the main thread free during interaction)

> **Skill rule**: `js-request-idle-callback`

Work that is not user-visible (analytics, telemetry flush, prefetch, deferred `localStorage` writes) should not run during a user interaction or the critical render path. Schedule it with `requestIdleCallback`, which runs the callback when the browser is idle, with a `timeout` so it still runs under sustained load. Fall back to `setTimeout` where `requestIdleCallback` is unavailable.

❌ **Incorrect** (blocks the interaction handler):

```typescript
function handleClick() {
	doCriticalWork();
	flushTelemetry(); // Competes with the interaction on the main thread
	writeAnalytics();
}
```

✅ **Correct** (defers non-critical work to idle time):

```typescript
const scheduleIdle =
	typeof requestIdleCallback === 'function'
		? requestIdleCallback
		: (cb: () => void, _options?: IdleRequestOptions) => setTimeout(cb, 0);

function handleClick() {
	doCriticalWork();
	scheduleIdle(
		() => {
			flushTelemetry();
			writeAnalytics();
		},
		{ timeout: 2000 },
	);
}
```

> **Spernakit note**: Where an app flushes telemetry/analytics from the client, route that flush, prefetch warming, and non-urgent `localStorage` writes through an idle callback so they don't block clicks, typing, or navigation. Data that must not be lost is also flushed when the page becomes hidden.

---

## 8. Advanced Patterns

**Impact: LOW**

Advanced optimization patterns for edge cases and specific scenarios.

### 8.1 Do Not Put Effect Events in Dependency Arrays

**Impact: LOW** (prevents lint errors and unnecessary re-runs)

> **Skill rule**: `advanced-effect-event-deps`

React's `useEffectEvent` (stable in React 19.2+) creates event functions that must not be included in effect dependency arrays. Their identity changes on every render by design, so including one re-runs the effect on every render. Values the effect should react to stay in the array.

❌ **Incorrect** (effect event in deps):

```tsx
import { useEffect, useEffectEvent } from 'react';

function Chat({ roomId, onConnected }: { roomId: string; onConnected: () => void }) {
	const handleConnected = useEffectEvent(onConnected);

	useEffect(() => {
		const connection = createConnection(roomId);
		connection.on('connected', handleConnected);
		connection.connect();
		return () => connection.disconnect();
	}, [roomId, handleConnected]); // ❌ Reconnects on every render
}
```

✅ **Correct** (omit the event, keep the reactive value):

```tsx
import { useEffect, useEffectEvent } from 'react';

function Chat({ roomId, onConnected }: { roomId: string; onConnected: () => void }) {
	const handleConnected = useEffectEvent(onConnected);

	useEffect(() => {
		const connection = createConnection(roomId);
		connection.on('connected', handleConnected);
		connection.connect();
		return () => connection.disconnect();
	}, [roomId]); // ✅ Effect event is not a dependency
}
```

### 8.2 Initialize App Once, Not Per Mount

**Impact: LOW-MEDIUM** (avoids duplicate init in development)

> **Skill rule**: `advanced-init-once`

Don't put app-wide initialization inside `useEffect([])`: components remount and effects re-run (especially in StrictMode). Use a module-level guard.

❌ **Incorrect** (runs twice in dev, re-runs on remount):

```tsx
function App() {
	useEffect(() => {
		loadFromStorage();
		checkAuthToken();
	}, []);
}
```

✅ **Correct** (once per app load):

```tsx
let didInit = false;

function App() {
	useEffect(() => {
		if (didInit) return;
		didInit = true;
		loadFromStorage();
		checkAuthToken();
	}, []);
}
```

### 8.3 Store Event Handlers in Refs

**Impact: LOW** (stable subscriptions)

> **Skill rule**: `advanced-event-handler-refs`

A callback used by an effect that should not re-subscribe when the callback changes goes through an Effect Event, or on React older than 19.2 through a ref. Update the ref in an effect: writing `ref.current` during render breaks the Rules of React, and React Compiler then skips the whole component.

❌ **Incorrect** (writes the ref during render):

```tsx
function useWindowEvent(event: string, handler: (e: Event) => void) {
	const handlerRef = useRef(handler);
	handlerRef.current = handler;

	useEffect(() => {
		const listener = (e: Event) => handlerRef.current(e);
		window.addEventListener(event, listener);
		return () => window.removeEventListener(event, listener);
	}, [event]);
}
```

✅ **Correct** (React 19.2+):

```tsx
function useWindowEvent(event: string, handler: (e: Event) => void) {
	const onEvent = useEffectEvent(handler);

	useEffect(() => {
		const listener = (e: Event) => onEvent(e);
		window.addEventListener(event, listener);
		return () => window.removeEventListener(event, listener);
	}, [event]);
}
```

✅ **Correct** (older React):

```tsx
function useWindowEvent(event: string, handler: (e: Event) => void) {
	const handlerRef = useRef(handler);

	useEffect(() => {
		handlerRef.current = handler;
	}, [handler]);

	useEffect(() => {
		const listener = (e: Event) => handlerRef.current(e);
		window.addEventListener(event, listener);
		return () => window.removeEventListener(event, listener);
	}, [event]);
}
```

### 8.4 useEffectEvent for Latest Values in Effects

**Impact: LOW** (prevents effect re-runs)

> **Skill rule**: `advanced-use-latest`

React's `useEffectEvent` (stable since React 19.2) lets an effect call code that sees the latest props and state without listing them as dependencies.

✅ **Correct**:

```tsx
import { useEffect, useEffectEvent } from 'react';

function Timer({ interval, onTick }: { interval: number; onTick: () => void }) {
	const handleTick = useEffectEvent(() => {
		onTick();
	});

	useEffect(() => {
		const id = setInterval(() => {
			handleTick(); // Always calls latest onTick without dependency churn
		}, interval);
		return () => clearInterval(id);
	}, [interval]); // ✅ Only interval is a dependency
}
```

**Limits to check**: An Effect Event may be called only from effects or other Effect Events of the same component. It is not a stable callback: do not pass it to another component or hook, or use it as an event handler. Using it to silence a dependency that should re-run the effect is a finding.

---

## Audit Checklist

### Critical Issues 🚨

**Eliminating Waterfalls**

- [ ] **Critical**: No sequential async operations that could be parallel (`Promise.all`, `better-all`)
- [ ] **Critical**: API routes start independent operations immediately (start early, await late)
- [ ] **Critical**: No waterfall chains in data fetching

**Bundle Size Optimization**

- [ ] **Critical**: Direct imports used instead of barrel files where the barrel reaches the bundle (see 2.1 scope)
- [ ] **Critical**: Heavy components use `React.lazy()` with Suspense fallbacks

**Server-Side Security**

- [ ] **Critical**: All backend endpoints authenticate and authorize (Elysia guards)
- [ ] **Critical**: No reliance solely on frontend route guards for security
- [ ] **Critical**: No request- or user-scoped data in module-level variables

**Server-Side Performance**

- [ ] **Critical**: Nested data fetches chained per item in `Promise.all` (no blocking on slow items)

### High Priority Issues ⚠️

**Eliminating Waterfalls**

- [ ] **High**: Cheap sync conditions checked before async flags (avoid paying for async when guard fails)
- [ ] **High**: Async operations deferred until actually needed (avoid blocking unused code paths)
- [ ] **High**: Data shared by several components is fetched once (same query key, or one cached promise read with `use()`)

**Bundle Size Optimization**

- [ ] **High**: React Compiler, where configured, verified in the build output (see Pre-Audit Setup step 2)
- [ ] **High**: Large modules conditionally loaded based on feature activation
- [ ] **High**: Import and file paths statically analyzable by bundler (no dynamic path composition)

**Server-Side Performance**

- [ ] **High**: LRU cache used for cross-request deduplication in backend services
- [ ] **High**: Static files read once at module level, not per request

**Client-Side Data Fetching**

- [ ] **High**: TanStack Query used for automatic request deduplication
- [ ] **High**: Query keys are stable, structured arrays including every dependency; mutations invalidate targeted keys (not the whole cache) and every key that shows the changed record; optimistic updates roll back on error (see 4.5)

**Re-render Optimization**

- [ ] **High**: No components defined inside other components (causes remount on every render)

**Rendering Performance**

- [ ] **High**: CSS content-visibility applied to long lists that are neither paged nor virtualized
- [ ] **High**: Resource hints used for critical resources (preconnect, preload, prefetchDNS)
- [ ] **High**: Script tags use defer or async to avoid render-blocking

### Medium Priority Issues 📋

**Bundle Size Optimization**

- [ ] **Medium**: Non-critical third-party libs deferred (analytics, logging)
- [ ] **Medium**: Heavy chunks preloaded on user intent (hover/focus)
- [ ] **Medium**: Bundle size analysis performed regularly

**Server-Side Performance**

- [ ] **Medium**: Non-blocking side effects use fire-and-forget promises with `.catch()` or `onAfterResponse` (logging, analytics, email)

**Client-Side Data Fetching**

- [ ] **Medium**: localStorage reads and writes wrapped in try-catch
- [ ] **Medium**: localStorage data versioned to prevent schema conflicts (key suffix, or Zustand `persist` `version`)
- [ ] **Medium**: Only necessary fields stored in localStorage
- [ ] **Medium**: Passive listeners used for wheel/touch events on elements (see 4.2 scope)

**Re-render Optimization**

- [ ] **Medium**: State reads deferred to usage point (avoid premature subscriptions)
- [ ] **Medium**: Functional setState updates used when state depends on previous value
- [ ] **Medium**: Lazy state initialization used for expensive initial values
- [ ] **Medium**: Transitions used for non-urgent frequent updates (scroll tracking)
- [ ] **Medium**: Derived state subscribed to instead of continuous values
- [ ] **Medium**: Expensive work extracted to memoized components (without React Compiler)
- [ ] **Medium**: Default non-primitive props hoisted to constants (for memo'd components, without React Compiler)
- [ ] **Medium**: Derived state computed during render, not in effects
- [ ] **Medium**: Interaction logic in event handlers, not state + effect
- [ ] **Medium**: Refs used for transient frequent values (mouse position, intervals)
- [ ] **Medium**: Combined computations and effects split by independent dependencies (see 5.14 for compiler projects)
- [ ] **Medium**: useDeferredValue used for expensive renders triggered by user input

**Rendering Performance**

- [ ] **Medium**: Ternary operators used instead of `&&` for falsy/numeric conditional rendering
- [ ] **Medium**: Theme set before the first paint, with and without a saved choice
- [ ] **Medium**: Activity component used for show/hide where state must survive

**JavaScript Performance**

- [ ] **Medium**: Layout thrashing avoided (reads batched before/after writes, CSS classes preferred)
- [ ] **Medium**: Repeated expensive function calls cached
- [ ] **Medium**: toSorted() used instead of sort() on props, state, and cached data
- [ ] **Medium**: Non-critical work (analytics, telemetry flush, prefetch) deferred with requestIdleCallback

### Low Priority Issues 💡

**Client-Side Data Fetching**

- [ ] **Low**: Global event listeners deduplicated (module-level pattern)

**Re-render Optimization**

- [ ] **Low**: Narrow effect dependencies (primitive values instead of objects)
- [ ] **Low**: Avoid useMemo for simple primitive expressions (without React Compiler)

**Rendering Performance**

- [ ] **Low**: Static JSX elements hoisted outside components (without React Compiler)
- [ ] **Low**: SVG animations applied to wrapper div for hardware acceleration
- [ ] **Low**: SVG precision optimized with SVGO
- [ ] **Low**: useTransition preferred over manual loading state

**JavaScript Performance**

- [ ] **Low**: Index maps and Sets built for repeated lookups
- [ ] **Low**: Multiple array iterations combined into single pass
- [ ] **Low**: Storage API calls cached in hot code paths
- [ ] **Low**: Loop used for min/max instead of sort
- [ ] **Low**: Property access cached in loops
- [ ] **Low**: Early length check for array comparisons
- [ ] **Low**: Early returns once the result is known
- [ ] **Low**: RegExp creation hoisted outside loops
- [ ] **Low**: flatMap used for map+filter in one pass

**Advanced Patterns**

- [ ] **Low**: Handlers used by effects go through an Effect Event (or a ref on React older than 19.2); no ref written during render
- [ ] **Low**: useEffectEvent not included in effect dependency arrays or used outside effects
- [ ] **Low**: App-wide initialization guarded against remount (module-level flag)

---

## Report Template

````markdown
# React Best Practices Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Score**: [Score]/100
**Critical Issues Found**: [Number]
**High Priority Issues Found**: [Number]
**Medium Priority Issues Found**: [Number]
**Low Priority Issues Found**: [Number]

**Performance Impact Summary**:

- Waterfalls eliminated: [Yes/No/Partial]
- Bundle size optimized: [Yes/No/Partial]
- Server-side performance: [Score]/15
- Client-side efficiency: [Score]/15

## Category Breakdown

### 1. Eliminating Waterfalls (CRITICAL)

**Score**: [Score]/25
**Issues Found**: [Number]

| ID   | Issue         | Impact              | Location    | Fix        |
| ---- | ------------- | ------------------- | ----------- | ---------- |
| [ID] | [Description] | [2-10× improvement] | [File:Line] | [Solution] |

### 2. Bundle Size Optimization (CRITICAL)

**Score**: [Score]/25
**Issues Found**: [Number]

| ID   | Issue         | Impact            | Location    | Fix        |
| ---- | ------------- | ----------------- | ----------- | ---------- |
| [ID] | [Description] | [200-800ms saved] | [File:Line] | [Solution] |

### 3. Server-Side Performance (HIGH)

**Score**: [Score]/15
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

### 4. Client-Side Data Fetching (HIGH)

**Score**: [Score]/15
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

### 5. Re-render Optimization (MEDIUM)

**Score**: [Score]/10
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

### 6-8. Rendering, JavaScript, and Advanced Patterns (MEDIUM/LOW)

**Score**: [Score]/10
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

## Detailed Findings

### Critical Issues 🚨

#### Issue #1: [Title]

- **Severity**: Critical (Level 1)
- **Category**: [Waterfalls/Bundle/Security]
- **Impact**: [Performance impact description]
- **Location**: `path/to/file.ts:line`
- **Code**:

    ```typescript
    // Incorrect code
    ```

- **Fix**:

    ```typescript
    // Correct code
    ```

- **Effort Estimate**: [Hours/Days]
- **Dependencies**: [Any blocking factors]

### High Priority Issues ⚠️

[Similar format for high priority issues]

### Medium Priority Issues 📋

[Similar format for medium priority issues]

### Low Priority Issues 💡

[Similar format for low priority issues]

## Recommendations

### Immediate Actions (0-7 days)

1. **[Critical waterfall elimination]**
    - Impact: 2-10× improvement
    - Effort: [Low/Medium/High]
    - Files: [List of affected files]

2. **[Critical bundle size optimization]**
    - Impact: [200-800ms] faster imports
    - Effort: [Low/Medium/High]
    - Files: [List of affected libraries]

### Short-term Actions (1-4 weeks)

1. **[High priority server-side optimization]**
    - Impact: [Description]
    - Effort: [Low/Medium/High]

2. **[High priority client-side optimization]**
    - Impact: [Description]
    - Effort: [Low/Medium/High]

### Long-term Actions (1-3 months)

1. **[Medium priority re-render optimization]**
    - Impact: [Description]
    - Effort: [Low/Medium/High]

2. **[JavaScript performance improvements]**
    - Impact: [Description]
    - Effort: [Low/Medium/High]

## Metrics and KPIs

- **Waterfall Elimination**: [Percentage]% of async operations parallelized
- **Bundle Size**: [Current]KB → [Target]KB (improvement: [Percentage]%)
- **LRU Cache Usage**: [Count] backend services using LRU caching
- **TanStack Query Integration**: [Percentage]% of data fetching using useQuery
- **Re-render Reduction**: [Percentage]% reduction in unnecessary re-renders

## Next Audit Date

Recommended: [Date] (Monthly for active development)

---

**Auditor**: [Name]
**Date**: [Date]
**Tools Used**: [Lighthouse, Bundle Analyzer, etc.]
**React Compiler Verified Compiling**: [Yes/No, with the application chunk count]
````

## Deliverables and Success Criteria

A successful audit produces the following:

- **Zero critical issues**: No sequential async operations that could be parallelized, no unguarded backend endpoints, no heavy components in the initial bundle.
- **Zero high-priority issues**: All data fetching uses TanStack Query, no components defined inside other components.
- **Score ≥ 90/100**: Based on the category breakdown in the report template.
- **Verified baseline**: The project's gate for ordinary work passes before and after any fixes.
- **Actionable report**: Each finding includes file/line location, severity, and a concrete fix with code example.

## References

- [Vercel React Best Practices Skill](https://github.com/vercel-labs/agent-skills/tree/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/react-best-practices): 70 rules, pinned source material
- [Vercel Blog Post](https://vercel.com/blog/introducing-react-best-practices)
- [React Documentation](https://react.dev)
- [React Compiler](https://react.dev/learn/react-compiler/introduction)
- [TanStack Query Documentation](https://tanstack.com/query/latest)
- [You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)

---

**Version**: 2.8
**Last Updated**: 2026-12-26
**Next Review**: 2027-01-26
