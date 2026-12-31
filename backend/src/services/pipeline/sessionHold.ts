import { describeHeldBranch, holdIsUntouched } from 'aidd-shared/runs/held-branch';
import { readSessionHold, sessionPin } from 'aidd-shared/runs/held-session';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { RecipeStepDefinition, WebRunStatus } from '../../types.ts';
import type { RunHold } from '../run/launchHold.ts';
import type { ExecutionContext, PipelineSessionRow } from './types.ts';

import { pipelineSessions, runs } from '../../db/schema.ts';
import { configString, runFailureNarrative, stringifyError } from './helpers.ts';

// A pipeline session launched to hold keeps every step's work on one branch in one locked worktree.
// `pipeline_sessions.hold` says whether a step may still start: 'open' while the session works,
// 'closing' from the moment it ends, 'closed' once its pin no longer names it. It is NULL for a
// session that doesn't hold, and nothing here runs for one.

export type HeldContext = Pick<ExecutionContext, 'hold' | 'projectDir' | 'sessionId'>;

export interface StepFailure {
	/** It wrote where it may not, which nothing passes over. */
	boundaryFailed?: true | undefined;
	errorMessage?: string | undefined;
	/** The step failed and is recorded as skipped, with this reason. Then `ok` is true. */
	leftOut?: string | undefined;
	needsPerson?: boolean | undefined;
	ok: boolean;
}

// Worktree outcomes that keep a run's work on its branch with no pin naming it, and every outcome
// that leaves work waiting there.
const UNHELD_WORK = ['blocked', 'conflict', 'refused', 'withheld'];
const KEPT_WORK = ['held', ...UNHELD_WORK];

type EndedRun = { stopReason: null | string; worktreeMergeStatus?: null | string } & Parameters<
	typeof runFailureNarrative
>[0];

/** The `hold` a session row takes when it ends. Set in the same write as its terminal status, so no
 * step can start in between. */
export const HOLD_AT_SESSION_END = sql<
	null | string
>`CASE WHEN ${pipelineSessions.hold} = 'open' THEN 'closing' ELSE ${pipelineSessions.hold} END`;

/**
 * Whether a run ended the way a step of a held session should: its commits are on the held branch
 * and nothing else went wrong. Elsewhere such a run is waiting for a person, as before.
 * @param context The step's context.
 * @param run The terminal run row.
 * @param run.stopReason Why the orchestrator stopped it.
 * @param run.worktreeMergeStatus How its worktree resolved.
 * @returns True when the step is done.
 */
export function heldAsAsked(
	context: Pick<ExecutionContext, 'hold'>,
	run: { stopReason: null | string; worktreeMergeStatus?: null | string },
): boolean {
	return (
		context.hold === true &&
		run.worktreeMergeStatus === 'held' &&
		run.stopReason === 'held_for_review'
	);
}

/**
 * Why a step's run failed the step. A step that just ended, one re-attached after a restart and an
 * auto-fix all ask here. In a session that holds, a run that kept work it couldn't hold failed its
 * step even when the run itself completed: the next step would start without that work.
 * @param context The step's context.
 * @param run The terminal run row.
 * @returns The error, or undefined when the step is done.
 */
export function stepRunError(
	context: Pick<ExecutionContext, 'hold'>,
	run: EndedRun,
): string | undefined {
	if (heldAsAsked(context, run)) return undefined;
	if (run.status !== 'completed') return runFailureNarrative(run);
	const outcome = run.worktreeMergeStatus ?? '';
	if (context.hold !== true || !UNHELD_WORK.includes(outcome)) return undefined;
	return `The run finished, but aidd could not hold all it left (${outcome}). The run's log says why.`;
}

/**
 * The status a step takes from its run, given {@link stepRunError}'s answer.
 * @param error The step's error, if its run failed it.
 * @param status The run's own status.
 * @returns `completed` for a done step, and never for a failed one.
 */
export function stepRunStatus(error: string | undefined, status: string): WebRunStatus {
	if (error === undefined) return 'completed';
	return status === 'completed' ? 'failed' : (status as WebRunStatus);
}

/**
 * The hold the session's next run works in: the one it has, or its own when there is none yet.
 * @param context The step's context.
 * @returns The run's hold, or undefined in a session that doesn't hold.
 * @throws {Error} When a person closed or landed the hold, so nothing may join it.
 */
export async function holdForNextRun(context: HeldContext): Promise<RunHold | undefined> {
	if (context.hold !== true) return undefined;
	const { projectDir, sessionId } = context;
	const hold = await readSessionHold(projectDir, sessionId);
	if (hold.kind === 'ended') throw new Error(`This session can't go on: ${hold.reason}.`);
	return hold.kind === 'open' ? { pin: hold.pin, sessionId } : { sessionId };
}

/**
 * Whether a recipe says a step may fail without ending the session, and the step only reads. In a
 * held session `onFailure: continue` counts for no other step, since the next one would build on
 * what the failed one left.
 * @param step The recipe step.
 * @param failure What it came to.
 * @returns True for a review-only skill step marked `onFailure: continue` that wrote nowhere.
 */
function mayBeLeftOut(step: RecipeStepDefinition | undefined, failure: StepFailure): boolean {
	return (
		failure.boundaryFailed !== true &&
		step?.stepType === 'skill' &&
		step.onFailure === 'continue' &&
		configString(step.configJson, 'executionIntent') === 'review-only'
	);
}

function asLeftOut({ errorMessage: why = 'It gave no reason.' }: StepFailure): StepFailure {
	const leftOut = `Left out, since this step failed and only reads. The held work is as it was. ${why}`;
	return { errorMessage: undefined, leftOut, needsPerson: false, ok: true };
}

/**
 * {@link SessionHolds.settle} for a step of any session; one that doesn't hold is left as it is.
 * @param lifecycle The session's lifecycle.
 * @param lifecycle.holds Its holds.
 * @param context The step's context.
 * @param outcome What the step came to.
 * @param step The step, when its own `onFailure` may count.
 * @returns The outcome to go on with.
 */
export async function settleFailure<T extends StepFailure>(
	lifecycle: { holds: SessionHolds },
	context: HeldContext,
	outcome: T,
	step?: RecipeStepDefinition,
): Promise<T> {
	return context.hold === true && !outcome.ok
		? lifecycle.holds.settle(context, outcome, step)
		: outcome;
}

export class SessionHolds {
	private readonly db: WebDatabase;

	constructor(db: WebDatabase) {
		this.db = db;
	}

	/**
	 * End a held session at a failed step once any of its work is held. Another attempt, an auto-fix
	 * or the next step would build on a branch whose last step failed. The session's `closing` state
	 * and error are saved here, before the step's row, so a restart can't go on from it. A step that
	 * only reads and may fail ({@link mayBeLeftOut}) is left out instead while the hold is untouched.
	 * @param context The step's context.
	 * @param failure What the failed step came to.
	 * @param step The step, when its own `onFailure` may count.
	 * @returns The same outcome, or one that says where the branch stands and is not retried.
	 */
	async settle<T extends StepFailure>(
		context: HeldContext,
		failure: T,
		step?: RecipeStepDefinition,
	): Promise<T> {
		if (await this.isEnding(context)) return { ...failure, needsPerson: true };
		if (mayBeLeftOut(step, failure) && (await this.leftUntouched(context)))
			return { ...failure, ...asLeftOut(failure) };
		const kept = await this.keptWork(context);
		if (kept === undefined) return failure;
		const errorMessage = `${failure.errorMessage ?? 'Step failed'}\n${kept}`;
		await this.db
			.update(pipelineSessions)
			.set({ errorMessage, hold: 'closing' })
			.where(
				and(eq(pipelineSessions.id, context.sessionId), eq(pipelineSessions.hold, 'open')),
			);
		return { ...failure, errorMessage, needsPerson: true };
	}

	/**
	 * Whether a failed step has ended the session. Every recipe level asks after each step, so no
	 * `onFailure: continue` at any level goes on.
	 * @param context The step's context.
	 * @returns True once no step may start.
	 */
	async isEnding(context: HeldContext): Promise<boolean> {
		if (context.hold !== true) return false;
		return (await this.sessionRow(context.sessionId))?.hold !== 'open';
	}

	/**
	 * The error a failed step ended the held session with. It says where the branch stands, which
	 * the usual summary of failed steps doesn't.
	 * @param context The session's context.
	 * @returns The saved error, or undefined when no step ended the session this way.
	 */
	async endingError(context: HeldContext): Promise<string | undefined> {
		if (context.hold !== true) return undefined;
		const row = await this.sessionRow(context.sessionId);
		return row?.hold === 'closing' ? (row.errorMessage ?? undefined) : undefined;
	}

	/**
	 * Why this session leaves out a step that the recipe marks `whenHeld`.
	 * @param context The step's context.
	 * @param step The recipe step.
	 * @returns The reason to record, or undefined when the step runs.
	 */
	async skipReason(
		context: HeldContext,
		step: RecipeStepDefinition,
	): Promise<string | undefined> {
		if (step.whenHeld === 'only') return this.onlyHeldSkipReason(context);
		if (context.hold !== true || step.whenHeld !== 'skip') return undefined;
		const pin = await sessionPin(context.projectDir, context.sessionId);
		const skill = configString(step.configJson, 'skillId');
		const what = skill === undefined ? `"${step.name}"` : `the ${skill} skill`;
		if (pin === undefined)
			return `Skipped: this session holds its work for review. It has held nothing so far; run ${what} yourself if it is still needed.`;
		// Later steps may still add to the hold, so the land command waits for the session report.
		return `Skipped: this session holds its work for review. Once the session ends and its work is landed, run ${what}. The session report gives the land command.`;
	}

	// A hold that was closed, or can't be read, is left to the step: it fails there, on its own row.
	private async onlyHeldSkipReason(context: HeldContext): Promise<string | undefined> {
		if (context.hold !== true)
			return 'Skipped: only a session that holds its work runs this step.';
		const hold = await readSessionHold(context.projectDir, context.sessionId).catch(() => null);
		return hold?.kind === 'none' ? 'Skipped: this session held nothing.' : undefined;
	}

	// A hold that can't be read counts as touched.
	private async leftUntouched({ projectDir, sessionId }: HeldContext): Promise<boolean> {
		const hold = await readSessionHold(projectDir, sessionId).catch(() => null);
		return hold?.kind === 'open' && (await holdIsUntouched(hold));
	}

	// Where the session's kept work is, or undefined when the failed step left nothing behind.
	private async keptWork({ projectDir, sessionId }: HeldContext): Promise<string | undefined> {
		try {
			const hold = await readSessionHold(projectDir, sessionId);
			if (hold.kind === 'open') return await describeHeldBranch(projectDir, hold);
			if (hold.kind === 'ended') return `The session's ${hold.reason}.`;
		} catch (err) {
			return `The session's held branch could not be read: ${stringifyError(err)}`;
		}
		return this.unheldWork(sessionId);
	}

	// A run whose hold was withheld or refused left commits that no pin names.
	private async unheldWork(sessionId: string): Promise<string | undefined> {
		const row = (
			await this.db
				.select({ branch: runs.worktreeBranch, dir: runs.worktreePath })
				.from(runs)
				.where(
					and(
						eq(runs.pipelineSessionId, sessionId),
						inArray(runs.worktreeMergeStatus, KEPT_WORK),
					),
				)
				.limit(1)
		)[0];
		if (row === undefined) return undefined;
		return `Its work was kept on ${row.branch ?? 'its branch'}, in ${row.dir ?? 'its worktree'}, but is not held, so aidd land can't land it. Finish it by hand.`;
	}

	private async sessionRow(
		sessionId: string,
	): Promise<Pick<PipelineSessionRow, 'errorMessage' | 'hold'> | undefined> {
		return (
			await this.db
				.select({
					errorMessage: pipelineSessions.errorMessage,
					hold: pipelineSessions.hold,
				})
				.from(pipelineSessions)
				.where(eq(pipelineSessions.id, sessionId))
				.limit(1)
		)[0];
	}
}
