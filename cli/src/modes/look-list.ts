// The last step of a session that holds its work: it reads the finished branch and hands back what a
// person has to look at. aidd tells it which records and criteria its list has to cover, checks the
// list and saves it. A list that can't be shown is saved as such and still completes the run, since
// the held work is as good without it.

import type { ModeContext, ModeResult } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';
import type { PromptPlan, RunPlan } from 'aidd-shared/plan/types';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { heldForReview } from 'aidd-shared/metadata/features';
import { specParts } from 'aidd-shared/metadata/records/spec-parts';
import { aiCoAuthors } from 'aidd-shared/runs/co-authors';
import { LOOK_LIST_SKILL, type LookList, parseLookList } from 'aidd-shared/runs/look-list';
import { lookListProblems } from 'aidd-shared/runs/look-list-check';
import { type SavedLook, writeLook } from 'aidd-shared/runs/look-list-file';
import { relative } from 'node:path';

interface HeldRecord {
	id: string;
	spec: string;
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

async function heldRecords(context: ModeContext, pin: HeldRunPin): Promise<HeldRecord[]> {
	const features = await projectStore(context).listFeatures({ includeAudit: true });
	return features
		.filter((feature) => heldForReview(feature)?.held.runId === pin.runId)
		.map(({ directory, id, spec }) => ({
			id: directory ?? id,
			spec: typeof spec === 'string' ? spec : '',
		}));
}

function recordLine({ id, spec }: HeldRecord): string {
	const numbers = specParts(spec).criteria.map(({ number }) => number);
	return numbers.length === 0
		? `- \`${id}\`: no numbered criteria`
		: `- \`${id}\`: criteria ${numbers.join(', ')}`;
}

/** The step's prompt, with the work and the records its list has to cover. */
export async function lookListPrompt(context: ModeContext, plan: RunPlan): Promise<PromptPlan> {
	const pin = joinedPin(plan);
	const records = await heldRecords(context, pin);
	const scope = [
		'## The held work',
		'',
		`The work is \`${pin.base}..${pin.head}\`, checked out here. The records it completed, with the criteria your list has to hold, each once and in this order:`,
		'',
		...(records.length === 0
			? ['- none, so `criteria` is an empty list']
			: records.map(recordLine)),
	].join('\n');
	return { ...plan.prompt, customDirective: `${plan.prompt.customDirective ?? ''}\n\n${scope}` };
}

async function checkedList(
	result: AgentRunResult,
	scope: { projectDir: string; records: HeldRecord[] },
): Promise<CheckedList> {
	const { directiveCompleted, lookList, reason } = result.structuredResult ?? {};
	if (directiveCompleted !== true)
		return { problems: [typeof reason === 'string' ? reason : 'the step did not finish it'] };
	const read = parseLookList(lookList);
	if (read.kind === 'faulty') return { problems: read.problems };
	// Nothing sent back reaches a run yet, so every round is a first one.
	const problems = await lookListProblems(read.list, { ...scope, points: [] });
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
	const checked = await checkedList(result, {
		projectDir,
		records: await heldRecords(context, pin),
	});
	const { base, head, runId } = pin;
	const look: SavedLook = {
		aiCoAuthors: (await aiCoAuthors(projectDir, base, head)) ?? null,
		base,
		head,
		heldRun: runId,
		madeAt: new Date().toISOString(),
		madeBy: context.runId,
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
