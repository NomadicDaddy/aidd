// The last step of a session that holds its work: it reads the finished branch and hands back what a
// person has to look at. aidd tells it which records and criteria its list has to cover, checks the
// list and saves it. A list that can't be shown is saved as such and still completes the run, since
// the held work is as good without it.

import type { ModeContext, ModeResult } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';
import type { PromptPlan, RunPlan } from 'aidd-shared/plan/types';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';
import type { RecordChange } from 'aidd-shared/runs/look-types';
import type { SentPoint } from 'aidd-shared/runs/sent-points';

import {
	type Feature,
	heldForReview,
	PARKED_FEATURE_STATUSES,
} from 'aidd-shared/metadata/features';
import { specParts } from 'aidd-shared/metadata/records/spec-parts';
import { aiCoAuthors } from 'aidd-shared/runs/co-authors';
import { readRecordTexts, type RecordTexts } from 'aidd-shared/runs/held-record-texts';
import { LOOK_LIST_SKILL, type LookList, parseLookList } from 'aidd-shared/runs/look-list';
import { lookListProblems } from 'aidd-shared/runs/look-list-check';
import { type SavedLook, writeLook } from 'aidd-shared/runs/look-list-file';
import { recordChanges } from 'aidd-shared/runs/record-changes';
import { readSentRound } from 'aidd-shared/runs/sent-points-file';
import { describePoints } from 'aidd-shared/runs/sent-rules';
import { relative } from 'node:path';

interface HeldRecord {
	id: string;
	spec: string;
}

/** The records the work completed or parked, what else it changed in the project's records, and the
 * points a person sent back to this session. */
interface HeldScope {
	changes: RecordChange[];
	points: SentPoint[];
	records: HeldRecord[];
}

type CheckedList = { list: LookList } | { problems: string[] };

export function isLookListRun(plan: RunPlan): boolean {
	return plan.prompt.skillId === LOOK_LIST_SKILL && plan.prompt.customDirectiveReadonly === true;
}

/** The hold this run joined; a run started on its own has none, and nothing to list. */
function joinedPin(plan: RunPlan): HeldRunPin {
	const pin = plan.worktree?.joined;
	if (pin === undefined)
		throw new Error(
			`The ${LOOK_LIST_SKILL} skill reads the work a session holds for review, and this run joined none. A recipe that holds its work runs it as its last step.`,
		);
	return pin;
}

// The project's own records, not the worktree's: there, a held record looks completed.
function projectStore(context: ModeContext): ModeContext['store'] {
	return context.findingLedgerStore ?? context.store;
}

async function sentBack(projectDir: string, { runId, session }: HeldRunPin): Promise<SentPoint[]> {
	if (session === undefined) return [];
	return (await readSentRound(projectDir, { heldRun: runId, session }))?.points ?? [];
}

/** Whether the work completed this record, or parked it: that one too has criteria to report on. */
function worksOn(feature: Feature, { runId }: HeldRunPin, texts: RecordTexts): boolean {
	const held = heldForReview(feature)?.held;
	if (held !== undefined) return held.runId === runId;
	const path = `features/${feature.directory ?? feature.id}/feature.json`;
	return PARKED_FEATURE_STATUSES.has(feature.status ?? '') && texts[path] !== undefined;
}

async function heldScope(context: ModeContext, pin: HeldRunPin): Promise<HeldScope> {
	const store = projectStore(context);
	const features = await store.listFeatures({ includeAudit: true });
	const texts = await readRecordTexts(store.projectDir, pin.runId);
	const records = features
		.filter((feature) => worksOn(feature, pin, texts))
		.map(({ directory, id, spec }) => ({
			id: directory ?? id,
			spec: typeof spec === 'string' ? spec : '',
		}));
	const changes = recordChanges(texts, {
		held: new Set(records.map(({ id }) => id)),
		titles: new Map(features.map(({ directory, id, title }) => [directory ?? id, title ?? id])),
	});
	return { changes, points: await sentBack(store.projectDir, pin), records };
}

/** The changes a person has to be told the reason for; a new record says it itself. */
function toExplain(changes: readonly RecordChange[]): RecordChange[] {
	return changes.filter(({ kind }) => kind !== 'new');
}

function changeLine({ fields, kind, record }: RecordChange): string {
	if (kind === 'removed') return `- \`${record}\`: removed`;
	return `- \`${record}\`: ${fields.map(({ field }) => field).join(', ')}`;
}

function recordLine({ id, spec }: HeldRecord): string {
	const numbers = specParts(spec).criteria.map(({ number }) => number);
	return numbers.length === 0
		? `- \`${id}\`: no numbered criteria`
		: `- \`${id}\`: criteria ${numbers.join(', ')}`;
}

function pointsSection(points: readonly SentPoint[]): string[] {
	if (points.length === 0) return ['Nothing was sent back, so `answers` is an empty list.'];
	return [
		'A person looked at this work before and sent these points back. `answers` says what became of each, once, by its id:',
		'',
		describePoints(points),
	];
}

/** The step's prompt, with the work and the records its list has to cover. */
export async function lookListPrompt(context: ModeContext, plan: RunPlan): Promise<PromptPlan> {
	const pin = joinedPin(plan);
	const { changes, points, records } = await heldScope(context, pin);
	const explain = toExplain(changes);
	const scope = [
		'## The held work',
		'',
		`The work is \`${pin.base}..${pin.head}\`, checked out here. The records it completed or parked, with the criteria your list has to hold, each once and in this order:`,
		'',
		...(records.length === 0
			? ['- none, so `criteria` is an empty list']
			: records.map(recordLine)),
		'',
		...(explain.length === 0
			? ['It changed no other record, so `recordNotes` is an empty list.']
			: [
					'What else it changed in records that were there before. `recordNotes` gives the reason for each, once:',
					'',
					...explain.map(changeLine),
				]),
		'',
		...pointsSection(points),
	].join('\n');
	return { ...plan.prompt, customDirective: `${plan.prompt.customDirective ?? ''}\n\n${scope}` };
}

async function checkedList(
	result: AgentRunResult,
	{ changes, points, records }: HeldScope,
	projectDir: string,
): Promise<CheckedList> {
	const { directiveCompleted, lookList, reason } = result.structuredResult ?? {};
	if (directiveCompleted !== true)
		return { problems: [typeof reason === 'string' ? reason : 'the step did not finish it'] };
	const read = parseLookList(lookList);
	if (read.kind === 'faulty') return { problems: read.problems };
	const problems = await lookListProblems(read.list, {
		changed: toExplain(changes).map(({ record }) => record),
		points: points.map(({ id }) => id),
		projectDir,
		records,
	});
	return problems.length === 0 ? { list: read.list } : { problems };
}

/** Check and save what this step handed back. Undefined for any other run, or when it handed nothing back. */
export async function lookListResult(
	context: ModeContext,
	plan: RunPlan,
	result: AgentRunResult,
): Promise<ModeResult | undefined> {
	if (!isLookListRun(plan)) return undefined;
	if (result.exitCode !== 0 || result.structuredResult === undefined) return undefined;
	const pin = joinedPin(plan);
	const { projectDir } = projectStore(context);
	const scope = await heldScope(context, pin);
	const checked = await checkedList(result, scope, projectDir);
	const { base, head, runId, session } = pin;
	const look: SavedLook = {
		aiCoAuthors: (await aiCoAuthors(projectDir, base, head)) ?? null,
		base,
		head,
		heldRun: runId,
		madeAt: new Date().toISOString(),
		madeBy: context.runId,
		recordChanges: scope.changes,
		session,
		...checked,
	};
	const path = relative(projectDir, await writeLook(projectDir, look)).replaceAll('\\', '/');
	return { complete: true, summary: summaryOf(look, path) };
}

function summaryOf({ aiCoAuthors: credited, problems }: SavedLook, path: string): string {
	const list =
		problems === undefined
			? `what to look at is saved to ${path}`
			: `the list of what to look at can't be shown (${problems.join('; ')}); saved to ${path}`;
	if (credited === null) return `${list}; the commits' co-authors could not be read`;
	const count = new Set(credited.map(({ commit }) => commit)).size;
	if (count === 0) return list;
	return `${list}; ${count} ${count === 1 ? 'commit credits' : 'commits credit'} an AI as co-author`;
}
