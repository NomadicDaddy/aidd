import type { FeatureLeaseService } from '../metadata/feature-leases.ts';
import type { AiddStore } from '../metadata/store.ts';
import type { AgentRunResult, StopReason } from '../orchestrator/result.ts';
import type { AiddMode, PromptPlan } from '../plan/types.ts';

export interface ModeContext {
	/** Cross-run feature lease coordinator, present on coding runs. Selection acquires a lease
	 * before claiming a feature and skips features leased by a concurrent live run against the
	 * same project (worktree or live-tree). */
	featureLeases?: FeatureLeaseService;
	/** Canonical project store for append-only lifecycle ledgers when `store` is worktree-rooted. */
	findingLedgerStore?: AiddStore;
	/** The git HEAD of the execution checkout, captured once at startup. Audit persistence pins
	 * each report's freshness basis to the revision the run actually inspected, separately from
	 * the canonical destination the reports land in. Undefined when it was not captured. */
	inspectedSourceRevision?: null | string;
	projectDir: string;
	rootDir?: string;
	runId?: string;
	scoringRoots?: readonly string[];
	store: AiddStore;
}

export interface SelectedWork {
	data?: unknown;
	description: string;
	id: string;
	kind?: 'feature' | 'generic' | 'none' | 'phase' | 'todo' | 'validation';
}

export interface ModeResult {
	artifacts?: Record<string, unknown>;
	complete: boolean;
	// A mode that has concluded the run can never succeed (e.g. the same work item failed
	// repeatedly with no way to make progress) sets fatal to end the run with a non-zero
	// classification instead of looping to max iterations and exiting 0. The orchestrator
	// finalizes the run with this exit code and stop reason immediately after the iteration.
	fatal?: { exitCode: number; stopReason?: StopReason };
	summary: string;
	// A mode that worked through everything it was given without all of it succeeding (audit mode
	// gave up on an audit) names here how the run is recorded when this result is its last. Unlike
	// `fatal` it never ends the run by itself: it only replaces the clean "completed" or "no work"
	// classification at the point the run was ending anyway.
	unsuccessfulEnding?: { exitCode: number; stopReason: StopReason };
}

export interface ModeSummary {
	text: string;
}

export interface ModeHandler {
	buildPromptPlan(context: ModeContext, work: SelectedWork): Promise<PromptPlan>;
	isComplete(context: ModeContext, result: ModeResult): Promise<boolean>;
	readonly name: AiddMode;
	processResult(context: ModeContext, result: AgentRunResult): Promise<ModeResult>;
	selectWork(context: ModeContext): Promise<SelectedWork>;
	summarize(context: ModeContext, result: ModeResult): Promise<ModeSummary>;
}
