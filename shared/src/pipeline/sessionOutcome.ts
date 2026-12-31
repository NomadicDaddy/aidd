import type { SessionOutcome, SessionOutcomeKind } from './sessionOutcomeLabels.ts';

import { scrubSecrets } from '../lib/secretScrubber.ts';
import { type ParkedRecord, parkedRecords } from '../runs/parked-work.ts';
import { decidingSteps, type OutcomeStep, summarizeFailedSteps } from './decidingSteps.ts';
import { stepFailedOnlyByStop } from './stepStop.ts';

// What a finished pipeline session came to, worked out from its steps, its runs and its hold every
// time it is asked for and never stored, so sessions from before this existed have one as well.

export interface OutcomeRun {
	id: string;
	/** True for a question asked too long ago to count as a reason to wait. */
	lapsed?: boolean;
	status: string;
	stopReason: null | string;
	summary: null | string;
}

export interface SessionOutcomeInput {
	errorMessage: null | string;
	/** Whether the session's work is held on a branch and hasn't landed. */
	held?: boolean;
	runs: readonly OutcomeRun[];
	/** Records a run parked that wait for nobody anymore: decided since, or gone. */
	settled?: ReadonlySet<string> | undefined;
	status: string;
	steps: readonly OutcomeStep[];
}

interface Facts extends SessionOutcomeInput {
	/** The deciding attempt of each top-level step. */
	deciding: OutcomeStep[];
	parked: ParkedRecord[];
}

const FRAGMENT_LIMIT = 300;
const HELD_REASON = 'Built, and kept apart until somebody has looked at it';
const ENDED = new Set(['completed', 'completed_with_failures', 'failed', 'stopped']);

function clip(text: string): string {
	return text.length > FRAGMENT_LIMIT ? `${text.slice(0, FRAGMENT_LIMIT - 1).trimEnd()}…` : text;
}

// Scrubbed before it is cut, so a cut can't leave part of a secret the scrubber no longer knows.
function firstLine(text: null | string | undefined): string {
	const lines = scrubSecrets(text ?? '').split('\n');
	return clip(lines.map((line) => line.trim()).find((line) => line !== '') ?? '');
}

function oneLine(text: null | string | undefined): string {
	return clip(
		scrubSecrets(text ?? '')
			.replaceAll(/\s+/gu, ' ')
			.trim(),
	);
}

function sentence(text: string): string {
	return /[.!?…]$/u.test(text) ? text : `${text}.`;
}

function withCause(text: string, cause: string): string {
	return cause === '' ? text : `${text}: ${cause}`;
}

function failedSteps(steps: readonly OutcomeStep[]): string {
	const names = steps.map((step) => `"${step.stepName}"`).join(', ');
	const cause = firstLine(steps.at(-1)?.errorMessage);
	return withCause(`${steps.length === 1 ? 'Step' : 'Steps'} ${names} failed`, cause);
}

function stoppedReason({ deciding, status, steps }: Facts): string {
	const at = deciding
		.filter((step) => step.status !== 'completed' && step.status !== 'skipped')
		.at(-1);
	const stopped = at === undefined ? 'Stopped' : `Stopped at step "${at.stepName}"`;
	const own = steps.filter(
		(step) => step.status === 'failed' && !stepFailedOnlyByStop(step, status),
	);
	return own.length === 0 ? stopped : `${stopped}. ${failedSteps(own)}`;
}

function failedReason({ deciding, errorMessage }: Facts): string {
	const failed = deciding.filter((step) => step.status === 'failed');
	return failed.length > 0
		? failedSteps(failed)
		: withCause('The session failed', firstLine(errorMessage));
}

function partialReason({ deciding }: Facts): string {
	const failed = deciding.filter((step) => step.status === 'failed');
	const names = summarizeFailedSteps(failed.map((step) => step.stepName));
	return withCause(names, firstLine(failed.at(-1)?.errorMessage));
}

function needsUser(run: OutcomeRun): boolean {
	return run.stopReason === 'blocked_needs_user_input';
}

// Whether every step that failed did so only because its run needs an answer from a person.
function failedOnlyForAnswer({ deciding, runs }: Facts): boolean {
	const asked = new Set(runs.filter(needsUser).map((run) => run.id));
	const failed = deciding.filter((step) => step.status === 'failed');
	return failed.length > 0 && failed.every(({ runId }) => runId !== null && asked.has(runId));
}

const waitsForAnswer = (run: OutcomeRun): boolean => needsUser(run) && run.lapsed !== true;

// A question stands as the run put it: the badge beside it already says that a person is asked. Beside
// a parked record, the sentence also names the work of the others.
function decisionReason({ held, parked, runs, steps }: Facts): string {
	const stops = runs.filter(waitsForAnswer).map((run) => {
		const step = steps.find((candidate) => candidate.runId === run.id);
		const name = step === undefined ? 'A run' : `Step "${step.stepName}"`;
		return oneLine(run.summary) || `${name} stopped for a person`;
	});
	const waits = [
		...parked.map(({ id, reason }) => `${id} is parked: ${oneLine(reason)}`),
		...stops,
	];
	if (held === true && parked.length > 0)
		waits.push('The rest is built, and kept apart until somebody has looked at it');
	return waits.map(sentence).join(' ');
}

// The run that found nothing, when no step of the session did anything else.
function noWorkRun({ runs, steps }: Facts): OutcomeRun | undefined {
	const byId = new Map(runs.map((run) => [run.id, run]));
	const worked = steps
		.filter(
			(step) =>
				step.phase === 'step' &&
				step.stepType !== 'recipe-ref' &&
				step.status === 'completed',
		)
		.map((step) => (step.runId === null ? undefined : byId.get(step.runId)));
	return worked.every((run) => run?.stopReason === 'no_work') ? worked[0] : undefined;
}

function doneReason({ deciding }: Facts): string {
	const count = (status: string) => deciding.filter((step) => step.status === status).length;
	const completed = count('completed');
	const skipped = count('skipped');
	const finished = `${completed} ${completed === 1 ? 'step' : 'steps'} finished`;
	return skipped === 0 ? finished : `${finished}, ${skipped} skipped`;
}

interface Resolved {
	kind: SessionOutcomeKind;
	reason: string;
}

function endedShort(facts: Facts): Resolved | undefined {
	switch (facts.status) {
		case 'completed_with_failures':
			return { kind: 'completed_with_failures', reason: partialReason(facts) };
		case 'failed':
			return { kind: 'failed', reason: failedReason(facts) };
		case 'stopped':
			return { kind: 'stopped', reason: stoppedReason(facts) };
		default:
			return undefined;
	}
}

// When several fit, the first of these wins: stopped, failed, completed_with_failures,
// waits_for_decision, ready_for_review, no_work, done. A session whose only failure is a run that
// needs an answer waits for that answer; it didn't fail.
function resolve(facts: Facts): Resolved {
	const { held, parked, runs, status } = facts;
	const short =
		status !== 'stopped' && failedOnlyForAnswer(facts) ? undefined : endedShort(facts);
	if (short !== undefined) return short;
	if (parked.length > 0 || runs.some(waitsForAnswer))
		return { kind: 'waits_for_decision', reason: decisionReason(facts) };
	if (held === true) return { kind: 'ready_for_review', reason: HELD_REASON };
	const idle = noWorkRun(facts);
	if (idle !== undefined)
		return {
			kind: 'no_work',
			reason: oneLine(idle.summary) || 'No eligible work was selected',
		};
	return { kind: 'done', reason: doneReason(facts) };
}

/**
 * What a finished session came to, with one sentence that names what it is about.
 * @param input The session's status and error, its steps, its runs and its hold.
 * @returns The outcome, or undefined while the session is still going.
 */
export function deriveSessionOutcome(input: SessionOutcomeInput): SessionOutcome | undefined {
	if (!ENDED.has(input.status)) return undefined;
	const parked = [
		...new Map(
			input.runs
				.flatMap((run) => parkedRecords(run.summary))
				.filter(({ id }) => input.settled?.has(id) !== true)
				.map((record) => [record.id, record]),
		).values(),
	];
	const { kind, reason } = resolve({ ...input, deciding: decidingSteps(input.steps), parked });
	return {
		kind,
		parkedRecords: parked.map((record) => record.id),
		reason: sentence(scrubSecrets(reason)),
	};
}
