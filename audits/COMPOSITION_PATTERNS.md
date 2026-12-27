---
title: 'React Composition Patterns Audit (Vercel)'
last_updated: '2026-12-26'
version: '1.6'
category: 'Frontend'
priority: 'Medium'
estimated_time: '30-60 minutes'
frequency: 'Monthly'
lifecycle: 'active'
---

# React Composition Patterns Audit

Based on
[Vercel's React Composition Patterns skill](https://github.com/vercel-labs/agent-skills/tree/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/composition-patterns),
synchronized against `vercel-labs/agent-skills@18e8440`. Companion audit to
[REACT_BEST_PRACTICES.md](./REACT_BEST_PRACTICES.md).

Composition patterns for building flexible, maintainable React components. Covers the 8 upstream rules across 4 categories (component architecture, state management, implementation patterns, and React 19 APIs), plus one Spernakit rule for `asChild` (3.3).

## Executive Summary

**Target Audience**: Component library authors, feature developers building reusable UI

**Core Principle**: Avoid boolean prop proliferation by using compound components, lifting state into providers, and composing internals. These patterns make codebases easier to maintain and extend.

**Key Priorities**

- **Eliminate boolean props**: Each boolean doubles possible states, creating exponential complexity
- **Use compound components**: Shared context, explicit composition, no prop drilling
- **Decouple state from UI**: Providers own state; UI consumes a generic interface
- **Prefer children over render props**: Cleaner composition, better readability

**Impact Levels**

- **HIGH**: Component architecture (boolean props, compound components)
- **MEDIUM**: State management, implementation patterns, React 19 APIs

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Spernakit Applicability

This audit fully applies to spernakit applications (React 19 + Vite). All 8 upstream rules and rule 3.3 are relevant.

### Context vs Zustand Clarification

Spernakit keeps client state in Zustand and server state in TanStack Query, not in React Context. This refers to **global/app-level state** (auth, theme, sidebar, workspace). The composition patterns in this audit use React Context for **local compound component state**, a different use case that is fully compatible with spernakit's architecture.

| Use Case                                  | Correct Approach                                |
| ----------------------------------------- | ----------------------------------------------- |
| Global app state (auth, theme, workspace) | Zustand store with persist                      |
| Server state (API data)                   | TanStack Query                                  |
| Local compound component state            | React Context via provider pattern (this audit) |
| Form state within a compound component    | Context provider wrapping composed children     |

### React 19 Alignment

Spernakit uses React 19 with React Compiler enabled. All React 19 patterns in this audit (ref as prop, `use()` instead of `useContext()`, `<MyContext value={}>` instead of `<MyContext.Provider value={}>`) are the correct approach. React Compiler's automatic memoization is compatible with compound component patterns; no manual `React.memo` needed on subcomponents. This holds only where the compiler is verified compiling (Pre-Audit Setup step 2). Without it, a context `value={{ … }}` built during render is new on every render and re-renders every consumer, so the value needs `useMemo`.

## Table of Contents

1. [Component Architecture](#1-component-architecture) - **HIGH**
2. [State Management](#2-state-management) - **MEDIUM**
3. [Implementation Patterns](#3-implementation-patterns) - **MEDIUM**
4. [React 19 APIs](#4-react-19-apis) - **MEDIUM**

---

## Pre-Audit Setup

Before beginning the audit, prepare search commands to identify composition pattern issues in the target codebase:

1. **Establish the baseline**: Use the gate the project allows for ordinary work (`bun run smoke:qc:fast` where it exists), or its retained result for the audited commit.
2. **Verify React Compiler**: Check the build output, not the configuration, as described in step 2 of [REACT_BEST_PRACTICES.md](./REACT_BEST_PRACTICES.md#pre-audit-setup). With `@vitejs/plugin-react` 6 the compiler runs through `@rolldown/plugin-babel` with `reactCompilerPreset()`; a `react({ babel: … })` option is silently ignored.
3. **Scan for boolean prop proliferation**:
    ```bash
    # Find components with many boolean props (heuristic)
    rg "is[A-Z]\w*\??: boolean" frontend/src/ --type ts -c | sort -t: -k2 -rn | head -20
    ```
4. **Scan for forwardRef usage** (should be zero in React 19):
    ```bash
    rg "forwardRef" frontend/src/ --type ts
    ```
5. **Scan for useContext usage** (should use `use()` instead):
    ```bash
    rg "useContext" frontend/src/ --type ts
    ```
6. **Scan for legacy context providers** (Radix parts such as `TooltipPrimitive.Provider` are components, not contexts, and are fine):
    ```bash
    rg "<\w+(\.\w+)?\.Provider\b" frontend/src/ --type ts
    ```
7. **Scan for render props pattern**:
    ```bash
    rg "render\w+\??: \(" frontend/src/ --type ts
    ```

---

## 1. Component Architecture

**Impact: HIGH**

Fundamental patterns for structuring components to avoid prop proliferation and enable flexible composition.

### 1.1 Avoid Boolean Prop Proliferation

**Impact: CRITICAL** (prevents unmaintainable component variants)

> **Skill rule**: `architecture-avoid-boolean-props`

Don't add boolean props like `isThread`, `isEditing`, `isDMThread` to customize component behavior. Each boolean doubles possible states and creates unmaintainable conditional logic. Use composition instead.

**Warning signs**: A component accepts 3+ boolean props that control rendering behavior, or has nested ternaries/conditionals driven by prop flags.

> **Audit scope (avoid false positives)**: Count only flags that select what is rendered. Booleans that report a state (`open`, `disabled`, `isPending`, `canMoveUp`) are not variants. Two flags that must never disagree (such as `isBusy` and `isPending`) are a finding of a different kind: replace them with one status value.

Incorrect (boolean props create exponential complexity):

```tsx
function Composer({
	onSubmit,
	isThread,
	channelId,
	isDMThread,
	dmId,
	isEditing,
	isForwarding,
}: Props) {
	return (
		<form>
			<Header />
			<Input />
			{isDMThread ? (
				<AlsoSendToDMField id={dmId} />
			) : isThread ? (
				<AlsoSendToChannelField id={channelId} />
			) : null}
			{isEditing ? <EditActions /> : isForwarding ? <ForwardActions /> : <DefaultActions />}
			<Footer onSubmit={onSubmit} />
		</form>
	);
}
```

Correct (composition eliminates conditionals):

```tsx
function ChannelComposer() {
	return (
		<Composer.Frame>
			<Composer.Header />
			<Composer.Input />
			<Composer.Footer>
				<Composer.Attachments />
				<Composer.Formatting />
				<Composer.Emojis />
				<Composer.Submit />
			</Composer.Footer>
		</Composer.Frame>
	);
}

function ThreadComposer({ channelId }: { channelId: string }) {
	return (
		<Composer.Frame>
			<Composer.Header />
			<Composer.Input />
			<AlsoSendToChannelField id={channelId} />
			<Composer.Footer>
				<Composer.Formatting />
				<Composer.Emojis />
				<Composer.Submit />
			</Composer.Footer>
		</Composer.Frame>
	);
}

function EditComposer() {
	return (
		<Composer.Frame>
			<Composer.Input />
			<Composer.Footer>
				<Composer.Formatting />
				<Composer.Emojis />
				<Composer.CancelEdit />
				<Composer.SaveEdit />
			</Composer.Footer>
		</Composer.Frame>
	);
}
```

Each variant is explicit about what it renders. Shared internals without a monolithic parent.

### 1.2 Use Compound Components

**Impact: HIGH** (enables flexible composition without prop drilling)

> **Skill rule**: `architecture-compound-components`

Structure complex components as compound components with a shared context. Each subcomponent accesses shared state via context, not props. Consumers compose the pieces they need.

> **Audit scope (avoid false positives)**: Only flag a component for compound-component refactoring when it exhibits an actual problem: boolean-prop proliferation (see 1.1), nested prop-driven ternaries, or **3+ rendered variants** sharing one monolithic parent. A flat, single-use component with a simple, linear structure is **not** a violation; do not recommend compound decomposition where flat composition is already appropriate.

Incorrect (monolithic component with render props and boolean flags):

```tsx
function Composer({
	renderHeader,
	renderFooter,
	renderActions,
	showAttachments,
	showFormatting,
	showEmojis,
}: Props) {
	return (
		<form>
			{renderHeader?.()}
			<Input />
			{showAttachments && <Attachments />}
			{renderFooter ? (
				renderFooter()
			) : (
				<Footer>
					{showFormatting && <Formatting />}
					{showEmojis && <Emojis />}
					{renderActions?.()}
				</Footer>
			)}
		</form>
	);
}
```

Correct (compound components with shared context):

```tsx
const ComposerContext = createContext<ComposerContextValue | null>(null);

function useComposer() {
	const composer = use(ComposerContext);
	if (!composer) throw new Error('Composer parts must be inside a Composer provider');
	return composer;
}

function ComposerProvider({ children, state, actions, meta }: ProviderProps) {
	return <ComposerContext value={{ state, actions, meta }}>{children}</ComposerContext>;
}

function ComposerFrame({ children }: { children: React.ReactNode }) {
	return <form>{children}</form>;
}

function ComposerInput() {
	const {
		state,
		actions: { update },
		meta: { inputRef },
	} = useComposer();
	return (
		<input
			ref={inputRef}
			value={state.input}
			onChange={(e) => update((s) => ({ ...s, input: e.target.value }))}
		/>
	);
}

function ComposerSubmit() {
	const {
		actions: { submit },
	} = useComposer();
	return (
		<button type="button" onClick={submit}>
			Send
		</button>
	);
}

// Export as compound component
const Composer = {
	Provider: ComposerProvider,
	Frame: ComposerFrame,
	Input: ComposerInput,
	Submit: ComposerSubmit,
	Header: ComposerHeader,
	Footer: ComposerFooter,
};
```

Usage:

```tsx
<Composer.Provider state={state} actions={actions} meta={meta}>
	<Composer.Frame>
		<Composer.Header />
		<Composer.Input />
		<Composer.Footer>
			<Composer.Formatting />
			<Composer.Submit />
		</Composer.Footer>
	</Composer.Frame>
</Composer.Provider>
```

Consumers explicitly compose what they need. No hidden conditionals. State, actions, and meta are dependency-injected by a parent provider.

---

## 2. State Management

**Impact: MEDIUM**

Patterns for lifting state and managing shared context across composed components.

### 2.1 Decouple State Management from UI

**Impact: MEDIUM** (enables swapping state implementations without changing UI)

> **Skill rule**: `state-decouple-implementation`

The provider component should be the only place that knows how state is managed. UI components consume the context interface; they don't know if state comes from useState, Zustand, or a server sync.

> **Audit scope (avoid false positives)**: This applies to reusable composed UI that has, or needs, more than one state source. A page or a single-use component that reads a Zustand store or a TanStack Query hook directly follows the stack's architecture and is **not** a violation; do not recommend a context around it.

Incorrect (UI coupled to state implementation):

```tsx
function ChannelComposer({ channelId }: { channelId: string }) {
	// UI component knows about global state implementation
	const state = useGlobalChannelState(channelId);
	const { submit, updateInput } = useChannelSync(channelId);

	return (
		<Composer.Frame>
			<Composer.Input value={state.input} onChange={(e) => updateInput(e.target.value)} />
			<Composer.Submit onClick={() => submit()} />
		</Composer.Frame>
	);
}
```

Correct (state management isolated in provider):

```tsx
// Provider handles all state management details
function ChannelProvider({
	channelId,
	children,
}: {
	channelId: string;
	children: React.ReactNode;
}) {
	const { state, update, submit } = useGlobalChannel(channelId);
	const inputRef = useRef<HTMLInputElement>(null);

	return (
		<Composer.Provider state={state} actions={{ update, submit }} meta={{ inputRef }}>
			{children}
		</Composer.Provider>
	);
}

// UI component only knows about the context interface
function ChannelComposer() {
	return (
		<Composer.Frame>
			<Composer.Header />
			<Composer.Input />
			<Composer.Footer>
				<Composer.Submit />
			</Composer.Footer>
		</Composer.Frame>
	);
}

// Usage
function Channel({ channelId }: { channelId: string }) {
	return (
		<ChannelProvider channelId={channelId}>
			<ChannelComposer />
		</ChannelProvider>
	);
}
```

Different providers, same UI: swap the provider, keep the UI.

### 2.2 Define Generic Context Interfaces

**Impact: HIGH** (enables dependency-injectable state across use-cases)

> **Skill rule**: `state-context-interface`

Define a generic interface for your component context with three parts: `state`, `actions`, and `meta`. This interface is a contract that any provider can implement, enabling the same UI components to work with completely different state implementations. A small context with one provider and one or two values does not need the three-part shape.

Correct (generic interface enables dependency injection):

```tsx
// Define a GENERIC interface that any provider can implement
interface ComposerState {
	input: string;
	attachments: Attachment[];
	isSubmitting: boolean;
}

interface ComposerActions {
	update: (updater: (state: ComposerState) => ComposerState) => void;
	submit: () => void;
}

interface ComposerMeta {
	inputRef: React.RefObject<HTMLInputElement | null>;
}

interface ComposerContextValue {
	state: ComposerState;
	actions: ComposerActions;
	meta: ComposerMeta;
}

const ComposerContext = createContext<ComposerContextValue | null>(null);
```

UI components consume the interface, not the implementation:

```tsx
function ComposerInput() {
	const {
		state,
		actions: { update },
		meta,
	} = useComposer(); // See 1.2

	// Works with ANY provider that implements the interface
	return (
		<input
			ref={meta.inputRef}
			value={state.input}
			onChange={(e) => update((s) => ({ ...s, input: e.target.value }))}
		/>
	);
}
```

Different providers implement the same interface:

```tsx
// Provider A: Local state for ephemeral forms
function ForwardMessageProvider({ children }: { children: React.ReactNode }) {
	const [state, setState] = useState(initialState);
	const inputRef = useRef<HTMLInputElement>(null);
	const submit = useForwardMessage();

	return (
		<ComposerContext
			value={{
				state,
				actions: { update: setState, submit },
				meta: { inputRef },
			}}>
			{children}
		</ComposerContext>
	);
}

// Provider B: Global synced state for channels
function ChannelProvider({ channelId, children }: Props) {
	const { state, update, submit } = useGlobalChannel(channelId);
	const inputRef = useRef<HTMLInputElement>(null);

	return (
		<ComposerContext
			value={{
				state,
				actions: { update, submit },
				meta: { inputRef },
			}}>
			{children}
		</ComposerContext>
	);
}
```

The provider boundary is what matters, not the visual nesting. Components that need shared state just need to be within the provider, not inside the visual frame.

### 2.3 Lift State into Provider Components

**Impact: HIGH** (enables state sharing outside component boundaries)

> **Skill rule**: `state-lift-state`

Move state management into dedicated provider components. This allows sibling components outside the main UI to access and modify state without prop drilling or awkward refs.

Incorrect (state trapped inside component):

```tsx
function ForwardMessageComposer() {
	const [state, setState] = useState(initialState);
	const forwardMessage = useForwardMessage();

	return (
		<Composer.Frame>
			<Composer.Input />
			<Composer.Footer />
		</Composer.Frame>
	);
}

// Problem: How does this button access composer state?
function ForwardMessageDialog() {
	return (
		<Dialog>
			<ForwardMessageComposer />
			<MessagePreview /> {/* Needs composer state */}
			<DialogActions>
				<ForwardButton /> {/* Needs to call submit */}
			</DialogActions>
		</Dialog>
	);
}
```

Also incorrect: syncing state up via useEffect callbacks, or reading state from a ref on submit. Both are fragile workarounds for state that should be lifted.

Correct (state lifted to provider):

```tsx
function ForwardMessageProvider({ children }: { children: React.ReactNode }) {
	const [state, setState] = useState(initialState);
	const forwardMessage = useForwardMessage();
	const inputRef = useRef<HTMLInputElement>(null);

	return (
		<Composer.Provider
			state={state}
			actions={{ update: setState, submit: forwardMessage }}
			meta={{ inputRef }}>
			{children}
		</Composer.Provider>
	);
}

function ForwardMessageDialog() {
	return (
		<ForwardMessageProvider>
			<Dialog>
				<ForwardMessageComposer />
				<MessagePreview /> {/* Reads state from context */}
				<DialogActions>
					<CancelButton />
					<ForwardButton /> {/* Calls submit from context */}
				</DialogActions>
			</Dialog>
		</ForwardMessageProvider>
	);
}

function ForwardButton() {
	const { actions } = useComposer();
	return <button onClick={actions.submit}>Forward</button>;
}
```

**Key insight**: Components that need shared state don't have to be visually nested inside each other; they just need to be within the same provider.

---

## 3. Implementation Patterns

**Impact: MEDIUM**

Specific techniques for implementing compound components and context providers.

### 3.1 Create Explicit Component Variants

**Impact: MEDIUM** (self-documenting code, no hidden conditionals)

> **Skill rule**: `patterns-explicit-variants`

Instead of one component with many boolean props, create explicit variant components. Each variant composes the pieces it needs. The code documents itself.

Incorrect (one component, many modes):

```tsx
// What does this component actually render?
<Composer isThread isEditing={false} channelId="abc" showAttachments showFormatting={false} />
```

Correct (explicit variants):

```tsx
// Immediately clear what this renders
<ThreadComposer channelId="abc" />;

// Or
<EditMessageComposer messageId="xyz" />;

// Or
<ForwardMessageComposer messageId="123" />;
```

Each variant is explicit about:

- What provider/state it uses
- What UI elements it includes
- What actions are available

No boolean prop combinations to reason about. No impossible states.

### 3.2 Prefer Children Over Render Props

**Impact: MEDIUM** (cleaner composition, better readability)

> **Skill rule**: `patterns-children-over-render-props`

Use `children` for composition instead of `renderX` props. Children are more readable, compose naturally, and don't require understanding callback signatures.

Incorrect (render props):

```tsx
function Composer({
	renderHeader,
	renderFooter,
	renderActions,
}: {
	renderHeader?: () => React.ReactNode;
	renderFooter?: () => React.ReactNode;
	renderActions?: () => React.ReactNode;
}) {
	return (
		<form>
			{renderHeader?.()}
			<Input />
			{renderFooter ? renderFooter() : <DefaultFooter />}
			{renderActions?.()}
		</form>
	);
}

// Usage is awkward and inflexible
<Composer
	renderHeader={() => <CustomHeader />}
	renderFooter={() => (
		<>
			<Formatting />
			<Emojis />
		</>
	)}
	renderActions={() => <SubmitButton />}
/>;
```

Correct (compound components with children):

```tsx
function ComposerFrame({ children }: { children: React.ReactNode }) {
	return <form>{children}</form>;
}

function ComposerFooter({ children }: { children: React.ReactNode }) {
	return <footer className="flex">{children}</footer>;
}

// Usage is flexible and readable
<Composer.Frame>
	<CustomHeader />
	<Composer.Input />
	<Composer.Footer>
		<Composer.Formatting />
		<Composer.Emojis />
		<SubmitButton />
	</Composer.Footer>
</Composer.Frame>;
```

**When render props are still appropriate**: When the parent needs to pass data back to the child (e.g., list item renderers with index/item data).

```tsx
<List data={items} renderItem={({ item, index }) => <Item item={item} index={index} />} />
```

### 3.3 Use Radix `asChild` / Slot for Primitive Composition

**Impact: MEDIUM** (idiomatic stack composition; avoids prop-forwarding boilerplate)

> **Spernakit-specific** (no source skill rule; stack idiom)

Spernakit's canonical component layer is shadcn/ui, built on Radix UI. The endorsed mechanism for composing a Radix/shadcn primitive with a custom or wrapping element is the `asChild` prop, which delegates rendering to its child via Radix `Slot` (merging props and `ref` onto that child). This is the stack-native alternative to hand-rolled prop-forwarding and is **fully compatible with** the compound-component guidance above; `asChild` composition is not a violation of these patterns.

Incorrect (prop-forwarding boilerplate to make a link behave like a button):

```tsx
function LinkButton({ href, children, ...props }: Props) {
	// Re-implements Button styling/behavior just to render an anchor
	return (
		<a href={href} className={buttonClasses} {...props}>
			{children}
		</a>
	);
}
```

Correct (`asChild` delegates rendering to the child, merging Button's props/ref):

```tsx
<Button asChild>
	<a href={href}>{children}</a>
</Button>
```

**Audit guidance**: Do NOT flag idiomatic `asChild`/`Slot` usage as a deviation from compound-component patterns; it is the correct stack idiom. When you find a wrapper component that duplicates a shadcn primitive's styling/behavior solely to swap the rendered element, recommend `asChild` instead. The child passed to `asChild` must be a single element that spreads the props it receives and forwards `ref` (in React 19, `ref` is a regular prop; see §4.1).

**Check what the child gives up**: `asChild` replaces the primitive's own element, so the child must stay focusable and operable by keyboard. A tooltip trigger on a `<span>`, `<div>`, or badge without `tabIndex={0}` cannot be reached from the keyboard, and its content is lost there: report it as **Medium**, or **High** where the content is needed and appears nowhere else.

---

## 4. React 19 APIs

**Impact: MEDIUM**

React 19 API changes that affect composition patterns.

> Spernakit uses React 19. These patterns are the **required** approach, not optional.

### 4.1 React 19 API Changes

**Impact: MEDIUM** (cleaner component definitions and context usage)

> **Skill rule**: `react19-no-forwardref`

In React 19, `ref` is a regular prop (no `forwardRef` wrapper needed), and `use()` can read context in place of `useContext()`. React plans to deprecate `forwardRef` and `<Context.Provider>` in a future release; both still work, and `useContext()` is not deprecated.

**ref as a prop** - Incorrect (forwardRef in React 19):

```tsx
const ComposerInput = forwardRef<HTMLInputElement, Props>((props, ref) => {
	return <input ref={ref} {...props} />;
});
```

Correct (ref as a regular prop):

```tsx
function ComposerInput({ ref, ...props }: Props & { ref?: React.Ref<HTMLInputElement> }) {
	return <input ref={ref} {...props} />;
}
```

> **Audit guidance (forwardRef exception)**: Flag `forwardRef` as a **Medium** issue in feature code and in new components. A **single** `forwardRef` in a shared UI primitive (e.g. `Button`/`IconButton`) is **Low** severity and acceptable, for example where the code must also run on React 18. Do not escalate that lone-primitive case; prioritize feature-level `forwardRef`.

**use() instead of useContext()** - Incorrect:

```tsx
const value = useContext(MyContext);
```

Correct:

```tsx
const value = use(MyContext);
```

`use()` can also be called conditionally, unlike `useContext()`:

```tsx
function MaybeComposerInput({ standalone }: { standalone?: boolean }) {
	if (standalone) return <input />;

	// use() works after an early return
	const composer = use(ComposerContext);
	return <input readOnly value={composer?.state.input ?? ''} />;
}
```

A leftover `useContext()` is a consistency issue: **Low**.

**`<Context>` as the provider** - Incorrect:

```tsx
<ComposerContext.Provider value={composer}>{children}</ComposerContext.Provider>
```

Correct:

```tsx
<ComposerContext value={composer}>{children}</ComposerContext>
```

**Refs on `<Fragment>`** (React 19.3): a component that needs a handle on its children no longer needs a wrapper element for it. This is optional; its absence is not a finding.

---

## Audit Checklist

### High Priority Issues

**Component Architecture**

- [ ] **High**: No components with 3+ boolean props controlling render behavior
- [ ] **High**: Complex reusable components structured as compound components with shared context
- [ ] **High**: No monolithic components with nested ternaries driven by prop flags
- [ ] **High**: Each component variant is an explicit, named component (not a boolean mode)

### Medium Priority Issues

**State Management**

- [ ] **Medium**: For reusable composed UI, provider is the only place that knows state implementation details
- [ ] **Medium**: Parts of a compound component consume the context interface, not specific hooks/stores
- [ ] **Medium**: Context interfaces with several providers follow `{ state, actions, meta }` pattern
- [ ] **Medium**: State lifted into providers when siblings need shared access
- [ ] **Medium**: No useEffect callbacks or refs used to sync state between siblings

**Implementation Patterns**

- [ ] **Medium**: Children used for composition instead of `renderX` props (unless data passback needed)
- [ ] **Medium**: Render props only used when parent provides data to child
- [ ] **Medium**: Variant components are self-documenting (clear what they render)
- [ ] **Medium**: Radix/shadcn primitives composed via `asChild`/Slot, not duplicated prop-forwarding wrappers
- [ ] **Medium**: Every `asChild` child spreads props, forwards `ref`, and stays keyboard focusable

**React 19 APIs**

- [ ] **Medium**: No `forwardRef` in feature/new code; `ref` passed as regular prop (a lone legacy `forwardRef` in a shared primitive like `Button`/`IconButton` is **Low** and acceptable; see §4.1 exception)

### Low Priority Issues

**React 19 APIs**

- [ ] **Low**: `use()` used instead of `useContext()` for context consumption
- [ ] **Low**: No `<Context.Provider>` usage; use `<Context value={}>` directly (React 19)

---

## Report Template

````markdown
# Composition Patterns Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Score**: [Score]/100
**High Priority Issues Found**: [Number]
**Medium Priority Issues Found**: [Number]
**Low Priority Issues Found**: [Number]

**Composition Health Summary**:

- Boolean prop proliferation: [None/Minor/Major]
- Component architecture: [Score]/30
- State management: [Score]/30
- Implementation patterns: [Score]/20
- React 19 API compliance: [Score]/20

## Category Breakdown

### 1. Component Architecture (HIGH)

**Score**: [Score]/30
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

### 2. State Management (MEDIUM)

**Score**: [Score]/30
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

### 3. Implementation Patterns (MEDIUM)

**Score**: [Score]/20
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

### 4. React 19 APIs (MEDIUM)

**Score**: [Score]/20
**Issues Found**: [Number]

| ID   | Issue         | Impact   | Location    | Fix        |
| ---- | ------------- | -------- | ----------- | ---------- |
| [ID] | [Description] | [Impact] | [File:Line] | [Solution] |

## Detailed Findings

### High Priority Issues

#### Issue #1: [Title]

- **Severity**: High
- **Category**: [Architecture/State/Patterns/React19]
- **Impact**: [Description]
- **Location**: `path/to/file.tsx:line`
- **Code**:
    ```tsx
    // Current code
    ```
- **Fix**:
    ```tsx
    // Corrected code
    ```
- **Effort Estimate**: [Hours/Days]

### Medium Priority Issues

[Similar format]

### Low Priority Issues

[Similar format]

## Recommendations

### Immediate Actions (0-7 days)

1. **[Refactor boolean-heavy components]**
    - Impact: Eliminates exponential state complexity
    - Effort: [Low/Medium/High]
    - Files: [List of affected components]

### Short-term Actions (1-4 weeks)

1. **[Adopt compound component pattern]**
    - Impact: Enables flexible composition
    - Effort: [Low/Medium/High]

2. **[Lift state into providers]**
    - Impact: Enables sibling state sharing
    - Effort: [Low/Medium/High]

## Metrics

- **Boolean Prop Count**: [Current] components with 3+ boolean props
- **Compound Components**: [Count] compound component groups
- **forwardRef Usage**: [Count] remaining forwardRef instances
- **useContext vs use()**: [Count] remaining useContext calls

## Next Audit Date

Recommended: [Date] (Monthly for active development)

---

**Auditor**: [Name]
**Date**: [Date]
**React Compiler Verified Compiling**: [Yes/No]
````

## Deliverables

- A report covering all eight upstream composition rules plus the Spernakit `asChild` adaptation.
- `file:line` evidence and an observable composition cost for every finding.
- Valid `feature.json` records for confirmed actionable findings, using the shared severity mapping.
- The recorded gate result and an explicit statement when no source-rule gap remains.

## References

- [Vercel Composition Patterns Skill](https://github.com/vercel-labs/agent-skills/tree/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/composition-patterns)
- [React Documentation - Context](https://react.dev/learn/passing-data-deeply-with-context)
- [React Documentation - use()](https://react.dev/reference/react/use)
- [React Documentation - Extracting State Logic](https://react.dev/learn/extracting-state-logic-into-a-reducer)
- [Radix Primitives - Composition](https://www.radix-ui.com/primitives/docs/guides/composition)

---

**Version**: 1.6
**Last Updated**: 2026-12-26
**Next Review**: 2027-01-26
