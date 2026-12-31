import { orchestratorExitCodes } from 'aidd-shared/orchestrator/exit-codes';
import {
	allowlistLinkEscape,
	captureWriteGuardSnapshot,
	describeWriteGuardRevert,
	diffWriteViolations,
	revertWriteViolations,
	type WriteGuardSnapshot,
} from 'aidd-shared/pipeline/writeAllowlist';

import type { StepFailureKind } from '../../db/schema.ts';
import type { RecipeStepDefinition } from '../../types.ts';
import type { HookRunner } from './hookRunner.ts';
import type { ExecutionContext, StepDispatchResult } from './types.ts';

import { stringifyError } from './helpers.ts';

const METADATA_ALLOWLIST = ['.aidd'];
const UNCHECKABLE = 'Metadata-only session could not be checked against the .aidd/ write boundary';

/** The failure_kind a step row carries when it failed at the metadata-only write boundary, or was
 * refused because it doesn't fit the session's hold. Nothing continues past it. */
export const WRITE_BOUNDARY: StepFailureKind = 'write-boundary';
/** The failure_kind an in-flight row carries while one of its hooks' boundary checks is owed. */
export const BOUNDARY_PENDING: StepFailureKind = 'boundary-pending';

/**
 * A hook that threw after crossing the boundary. The boundary result travels with the error, so a
 * recipe-ref wrapper whose dispatch catches it still stops, rather than retrying or continuing past
 * what reads as an ordinary failure.
 */
export class HookBoundaryError extends Error {
	readonly boundaryError: string;

	constructor(boundaryError: string, cause: unknown) {
		super(`${boundaryError}; the hook then threw: ${stringifyError(cause)}`, { cause });
		this.name = 'HookBoundaryError';
		this.boundaryError = boundaryError;
	}
}

/**
 * Rethrow what a hook threw, once its result is on record: as a HookBoundaryError when the hook also
 * crossed the boundary, otherwise unchanged.
 * @param outcome - The hook's boundary outcome.
 */
export function rethrowHook(outcome: HookBoundaryOutcome): void {
	if (!outcome.thrown) return;
	if (outcome.boundaryError !== null) {
		throw new HookBoundaryError(outcome.boundaryError, outcome.thrown.error);
	}
	throw outcome.thrown.error;
}

// A pipeline step runs in the live project tree, which is shared, so a violation is reported and
// fails the step; nothing is reverted. revertWriteViolations in 'shared' mode reverts nothing and
// returns every path as not reverted, which the message then says. Null means the boundary held.
export async function writeBoundaryError(
	projectDir: string,
	baseline: WriteGuardSnapshot,
): Promise<null | string> {
	// A check that throws is an unavailable check, which fails the same way as a violation.
	try {
		return await boundaryViolation(projectDir, baseline);
	} catch (err) {
		return `${UNCHECKABLE}: ${stringifyError(err)}`;
	}
}

async function boundaryViolation(
	projectDir: string,
	baseline: WriteGuardSnapshot,
): Promise<null | string> {
	const violations = await diffWriteViolations(projectDir, METADATA_ALLOWLIST, baseline);
	// An unreadable worktree is not a clean one.
	if (violations === null)
		return 'Metadata-only session could not be checked against the .aidd/ write boundary (git status failed, a link under .aidd/ now leads out of the repository, or history no longer shows what was committed since the session began); the worktree is unverified';
	if (violations.length === 0) return null;
	const revertFailed = await revertWriteViolations(projectDir, baseline, violations, 'shared');
	const verb = violations.some((v) => v.destructivelyDiscarded)
		? 'destructively modified'
		: 'wrote';
	return `Metadata-only session ${verb} outside .aidd/: ${violations
		.map((v) => v.path)
		.join(', ')} - ${describeWriteGuardRevert(violations, revertFailed, 'shared')}`;
}

/**
 * What a step in this session has checked against the .aidd/ boundary. Every phase of an ordinary
 * step is. A recipe-ref wrapper's dispatch is not, because its leaf steps each guard themselves,
 * but its own hooks are; a wrapper with no hooks takes no snapshot at all.
 * @param context - The step's execution context.
 * @param step - The step definition.
 * @returns 'dispatch' (every phase), 'hooks' (hooks only) or 'none'.
 */
export function stepGuard(
	context: ExecutionContext,
	step: RecipeStepDefinition,
): 'dispatch' | 'hooks' | 'none' {
	if (context.metadataOnly !== true) return 'none';
	if (step.stepType !== 'recipe-ref') return 'dispatch';
	return step.preHookJson || step.postHookJson ? 'hooks' : 'none';
}

/**
 * Snapshot the tree ahead of one guarded phase, or say why it can't be guarded.
 * @param projectDir - The session's project tree.
 * @returns The snapshot, or the refusal message for a tree the boundary can't be enforced on.
 */
export async function openBoundary(
	projectDir: string,
): Promise<{ refusal: string } | { snapshot: WriteGuardSnapshot }> {
	try {
		return await snapshotOrRefusal(projectDir);
	} catch (err) {
		return { refusal: `${UNCHECKABLE}: ${stringifyError(err)}` };
	}
}

async function snapshotOrRefusal(
	projectDir: string,
): Promise<{ refusal: string } | { snapshot: WriteGuardSnapshot }> {
	// A link under .aidd/ that leads out of the repository would carry writes git can't see.
	const escape = allowlistLinkEscape(projectDir, METADATA_ALLOWLIST);
	const snapshot = escape === null ? await captureWriteGuardSnapshot(projectDir) : null;
	if (snapshot !== null) return { snapshot };
	return {
		refusal:
			escape === null
				? 'Metadata-only session cannot enforce the .aidd/ write boundary on a non-git project; refusing to run unguarded.'
				: `Metadata-only session cannot enforce the .aidd/ write boundary: ${escape} is a link that leads out of the repository, so a write through it would not be seen; refusing to run.`,
	};
}

/** A hook's boundary result, and the error it threw, if it threw. */
export interface HookBoundaryOutcome {
	boundaryError: null | string;
	thrown?: { error: unknown };
}

/**
 * Run one hook, checked against a snapshot taken just before it, so that it is never blamed for
 * what the dispatch wrote. A throwing hook is still checked; its error comes back for the caller
 * to record the result and rethrow.
 * @param hooks - The hook runner.
 * @param input - The hook to run.
 * @param guard - A snapshot to measure against, 'fresh' to take one now, or undefined when unguarded.
 * @returns The boundary error (or null) and any error the hook threw.
 */
export async function runGuardedHook(
	hooks: HookRunner,
	input: Parameters<HookRunner['run']>[0],
	guard: 'fresh' | undefined | WriteGuardSnapshot,
): Promise<HookBoundaryOutcome> {
	const projectDir = input.context.projectDir;
	const opened = guard === 'fresh' ? await openBoundary(projectDir) : { snapshot: guard };
	if ('refusal' in opened) return { boundaryError: hookMessage(input.phase, opened.refusal) };
	let thrown: { error: unknown } | undefined;
	try {
		await hooks.run(input);
	} catch (err) {
		thrown = { error: err };
	}
	const violation = opened.snapshot
		? await writeBoundaryError(projectDir, opened.snapshot)
		: null;
	const boundaryError = hookMessage(input.phase, violation);
	return thrown ? { boundaryError, thrown } : { boundaryError };
}

function hookMessage(phase: 'post-hook' | 'pre-hook', message: null | string): null | string {
	if (message === null) return null;
	return `${phase === 'pre-hook' ? 'Pre-hook' : 'Post-hook'}: ${message}`;
}

/**
 * Fold a boundary error into a dispatch result, after any dispatch error.
 * @param dispatch - The dispatch result so far.
 * @param boundaryError - The boundary violation or refusal.
 * @returns A failed, boundary-marked result.
 */
export function withBoundaryError(
	dispatch: StepDispatchResult,
	boundaryError: string,
): StepDispatchResult {
	const dispatchError = dispatch.ok ? undefined : dispatch.errorMessage;
	return {
		...dispatch,
		boundaryFailed: true,
		errorMessage: dispatchError ? `${dispatchError}; ${boundaryError}` : boundaryError,
		leftOut: undefined,
		ok: false,
	};
}

/**
 * Whether a managed run's own CLI stopped at its write allowlist. Only the exit code of the run a
 * managed step launched is trusted for this: a shell step or hook may exit 76 for any reason.
 * @param run - The managed run's terminal status and exit code.
 * @param run.exitCode - The run's exit code.
 * @param run.status - The run's terminal status.
 * @returns True when the run failed with writeAllowlistViolation.
 */
export function managedRunCrossedBoundary(run: {
	exitCode: null | number | undefined;
	status: string;
}): boolean {
	return (
		run.status !== 'completed' && run.exitCode === orchestratorExitCodes.writeAllowlistViolation
	);
}
