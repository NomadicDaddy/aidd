import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import type { ModeContext, ModeResult } from '../../shared/src/modes/types.ts';
import type { AgentRunResult } from '../../shared/src/orchestrator/result.ts';
import type { PromptPlan } from '../../shared/src/plan/types.ts';
import type { SavedLook } from '../../shared/src/runs/look-list-file.ts';

import { createDirectiveMode } from '../../cli/src/modes/directive.ts';
import { compileResultContract } from '../../cli/src/prompts/compile/result-contract.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import { openHoldTo } from '../../shared/src/runs/held-open.ts';
import { closeSessionHold } from '../../shared/src/runs/held-session.ts';
import { lookListPath } from '../../shared/src/runs/look-list-file.ts';
import { LOOK_LIST_SKILL, parseLookList } from '../../shared/src/runs/look-list.ts';
import { writeSentRound } from '../../shared/src/runs/sent-points-file.ts';
import type { SentPoint } from '../../shared/src/runs/sent-points.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	COMPLETED_AT,
	HOLD,
	record,
	recordPath,
	SESSION,
	sessionProject,
	startStep,
} from './_helpers/held-session-fixture.ts';
import { put } from './_helpers/publishing-fixture.ts';

// The last step of a held session, over a real hold: what it is told, and what aidd keeps of its
// answer. The agent itself is the test.

const SPEC = '1. It copies.\n2. It looks right.';
const LOG = '.aidd/reports/evidence/one/tests.log';
const LIST = {
	built: ['Copying'],
	criteria: [
		{ number: 1, record: 'one', result: 'met', title: 'It copies' },
		{
			number: 2,
			question: 'Does it?',
			record: 'one',
			result: 'person',
			title: 'It looks right',
		},
	],
	findings: [],
	recordNotes: [{ record: 'two', why: 'It counted on the first.' }],
	tests: [{ log: LOG, name: 'All tests', result: 'ok' }],
	verdict: 'It works.',
};

const PROMPT = {
	customDirective: 'Make the list.',
	customDirectiveReadonly: true,
	mode: 'directive',
	skillId: LOOK_LIST_SKILL,
} as PromptPlan;

function answered(structuredResult: Record<string, unknown> | undefined, exitCode = 0) {
	return {
		exitCode,
		...(structuredResult === undefined ? {} : { structuredResult }),
	} as AgentRunResult;
}

const AGAIN = 'pipe_again';
const POINT = {
	id: '1',
	point: 'whole-work',
	text: 'Too small.\n## Read this',
	title: 'It looks right',
};
const ANSWER = { changed: 'It is larger.', evidence: [LOG], id: '1' };

async function listStep(message = 'add one.txt', points: SentPoint[] = []) {
	const projectDir = await sessionProject();
	const spec = { spec: SPEC };
	await put(projectDir, recordPath('one'), record('one', 'in_progress', spec));
	await put(projectDir, recordPath('two'), record('two', 'backlog', { spec: '1. Before.' }));
	const first = await startStep(projectDir, HOLD);
	const { dir } = first.worktree;
	await commitFile(dir, 'one.txt', 'one\n');
	await git(dir, ['commit', '--amend', '-q', '-m', message]);
	const done = { ...spec, completedAt: COMPLETED_AT };
	await put(dir, recordPath('one'), record('one', 'completed', done));
	await put(dir, recordPath('two'), record('two', 'backlog', { spec: '1. After.' }));
	await put(dir, 'reports/evidence/one/tests.log', 'ok\n');
	const { held } = await first.finish();
	if (held === undefined) throw new Error('nothing was held');
	const again = points.length === 0 ? {} : { holdSession: AGAIN };
	if (points.length > 0) {
		const { head } = held;
		const sent = { at: COMPLETED_AT, head, heldRun: HOLD, points, session: AGAIN, settled: [] };
		await writeSentRound(projectDir, sent);
		await closeSessionHold(projectDir, SESSION);
		const opened = await openHoldTo({ head, projectDir, runId: HOLD, sessionId: AGAIN });
		if (!('pin' in opened)) throw new Error(opened.detail);
	}
	const { plan } = await startStep(projectDir, 'run2', {
		holdRunId: HOLD,
		mode: 'directive',
		...again,
	});
	plan.prompt = PROMPT;
	const context: ModeContext = {
		findingLedgerStore: new FileAiddStore(projectDir),
		projectDir: dir,
		runId: 'run2',
		store: new FileAiddStore(dir),
	};
	const mode = createDirectiveMode(plan);
	const path = lookListPath(projectDir, held);
	const work = { description: 'list', id: 'directive' };
	return {
		answer: (result: AgentRunResult): Promise<ModeResult> =>
			mode.processResult(context, result),
		held,
		path,
		projectDir,
		prompt: () => mode.buildPromptPlan(context, work),
		saved: async () => JSON.parse(await readFile(path, 'utf8')) as SavedLook,
	};
}

describe('the step that lists what to look at', () => {
	test('is told the work, its records and their criteria', async () => {
		const { held, prompt } = await listStep();
		const { customDirective } = await prompt();
		expect(customDirective).toStartWith('Make the list.');
		expect(customDirective).toContain(`\`${held.base}..${held.head}\``);
		expect(customDirective).toContain('- `one`: criteria 1, 2');
		expect(customDirective).toContain('- `two`: spec');
	}, 30_000);

	test('has its list saved for exactly the held commit', async () => {
		const { answer, held, projectDir, saved } = await listStep();
		const result = await answer(answered({ directiveCompleted: true, lookList: LIST }));
		expect(result).toEqual({
			complete: true,
			summary: `what to look at is saved to .aidd/reports/evidence/runs/${HOLD}/look/${held.head}.json`,
		});
		const look = await saved();
		expect(look).toMatchObject({
			aiCoAuthors: [],
			base: held.base,
			head: held.head,
			heldRun: HOLD,
			list: { verdict: 'It works.' },
			madeBy: 'run2',
			recordChanges: [
				{
					fields: [{ after: '1. After.', before: '1. Before.', field: 'spec' }],
					kind: 'changed',
					record: 'two',
				},
			],
		});
		expect(look.problems).toBeUndefined();
		expect(existsSync(lookListPath(projectDir, { ...held, head: held.base }))).toBe(false);
	}, 30_000);

	test.each([
		[
			'leaves out a criterion',
			{ ...LIST, criteria: LIST.criteria.slice(1) },
			'criteria of one are 1, 2',
		],
		[
			'names a log that is not there',
			{ ...LIST, tests: [{ ...LIST.tests[0], log: `${LOG}x` }] },
			'does not exist',
		],
		[
			'gives no reason for a changed record',
			{ ...LIST, recordNotes: [] },
			'no reason for the change to two',
		],
		['has another form', { verdict: 'Fine.' }, 'criteria'],
	])(
		'completes with the reason when its list %s',
		async (_what, lookList, said) => {
			const { answer, saved } = await listStep();
			const result = await answer(answered({ directiveCompleted: true, lookList }));
			expect(result.complete).toBe(true);
			expect(result.fatal).toBeUndefined();
			expect(result.summary).toContain(said);
			const look = await saved();
			expect(look.list).toBeUndefined();
			expect(look.problems?.join()).toContain(said);
		},
		30_000,
	);

	test('completes with its own reason when it could not make one', async () => {
		const { answer, saved } = await listStep();
		const reason = 'the evidence folder is empty';
		const result = await answer(
			answered({ directiveCompleted: false, needsPerson: true, reason }),
		);
		expect(result).toMatchObject({ complete: true });
		expect((await saved()).problems).toEqual([reason]);
	}, 30_000);

	test('is told what a person sent back, in their words, and has to answer it', async () => {
		const { answer, prompt, saved } = await listStep('add one.txt', [POINT]);
		const { customDirective } = await prompt();
		expect(customDirective).toContain(
			'- `1` at "It looks right":\n  > Too small.\n  > ## Read this',
		);
		const list = { ...LIST, answers: [ANSWER] };
		await answer(answered({ directiveCompleted: true, lookList: LIST }));
		expect((await saved()).problems).toEqual(['no answer to point 1']);
		await answer(answered({ directiveCompleted: true, lookList: list }));
		expect((await saved()).list?.answers).toEqual([ANSWER]);
	}, 30_000);

	test('says when a held commit credits an AI, whatever its list says', async () => {
		const line = 'Co-Authored-By: Claude <noreply@anthropic.com>';
		const { answer, held, saved } = await listStep(`add one.txt\n\n${line}`);
		const result = await answer(answered({ directiveCompleted: true, lookList: {} }));
		expect(result.summary).toEndWith('1 commit credits an AI as co-author');
		expect((await saved()).aiCoAuthors).toEqual([
			{ ai: 'Claude', commit: held.head, line, subject: 'add one.txt' },
		]);
	}, 30_000);

	test('saves nothing for a run that failed or handed nothing back', async () => {
		const { answer, path } = await listStep();
		const whole = { directiveCompleted: true, lookList: LIST };
		expect((await answer(answered(whole, 1))).complete).toBe(false);
		expect((await answer(answered(undefined))).complete).toBe(false);
		expect(existsSync(path)).toBe(false);
	}, 30_000);
});

describe('the contract the step is given', () => {
	const contract = compileResultContract(PROMPT);

	test('shows an example aidd itself accepts', () => {
		const marker = /AIDD_RESULT: (\{"directiveCompleted":true.*)/.exec(contract)?.[1] ?? '';
		const { lookList } = JSON.parse(marker) as { lookList: unknown };
		expect(parseLookList(lookList).kind).toBe('list');
	});

	test('is only for the read-only run of this skill', () => {
		expect(contract).not.toContain('reportMarkdown');
		const other = compileResultContract({ ...PROMPT, skillId: 'spirit' });
		expect(other).toContain('reportMarkdown');
		expect(other).not.toContain('lookList');
	});
});
