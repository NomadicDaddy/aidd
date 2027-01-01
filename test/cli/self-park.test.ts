import type { Feature } from 'aidd-shared/metadata/features';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';

import { describe, expect, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { FileAiddStore } from 'aidd-shared/metadata/store';

import { evaluateFeatureCompletion } from '../../cli/src/modes/coding/completion.ts';
import { flailingNudgeNote } from '../../cli/src/orchestrator/run/carryover-notes.ts';
import { renderLaunchContext } from '../../cli/src/prompts/compile/launch-context.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

const rootDir = join(import.meta.dir, '..', '..');
const FEATURE_ID = 'feature-live';

async function makeStore(name: string): Promise<FileAiddStore> {
	const projectDir = testTempDirSync(`self-park-${name}`);
	await mkdir(join(projectDir, '.aidd', 'features'), { recursive: true });
	return new FileAiddStore(projectDir);
}

/** Writes the record as an agent does: straight to disk, past the store's own checks. */
async function agentLeaves(store: FileAiddStore, feature: Record<string, unknown>): Promise<void> {
	const dir = join(store.metadataDir, 'features', FEATURE_ID);
	await mkdir(dir, { recursive: true });
	await Bun.write(
		join(dir, 'feature.json'),
		JSON.stringify({
			category: 'Core',
			description: 'A feature whose page is checked in the browser.',
			id: FEATURE_ID,
			passes: false,
			priority: 1,
			spec: '1. Verify the page renders in the browser.',
			title: 'Live feature',
			...feature,
		}),
	);
}

function iteration(
	finalText: string | undefined,
	statusAtSelection: string,
	structuredResult?: AgentRunResult['structuredResult'],
): AgentRunResult {
	return {
		events: finalText === undefined ? [] : [{ chunk: finalText, type: 'assistant_text' }],
		exitCode: 0,
		filesModified: [],
		selectedWork: {
			data: { id: FEATURE_ID, status: statusAtSelection },
			description: 'Live feature',
			id: FEATURE_ID,
			kind: 'feature',
		},
		transcript: '',
		...(structuredResult === undefined ? {} : { structuredResult }),
	};
}

async function parkIssues(store: FileAiddStore): Promise<string[]> {
	const { issues } = await store.validateFeatures({ includeAudit: true });
	return issues.map((issue) => issue.message).filter((message) => message.includes('blocked'));
}

describe('a park the agent makes itself', () => {
	test('to blocked, for a live check it could not do, is recognized and made valid', async () => {
		const store = await makeStore('blocked-check');
		await agentLeaves(store, { status: 'blocked' });
		expect(await parkIssues(store)).toHaveLength(1);

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration(
				'Live browser verification was blocked: the app did not answer.',
				'in_progress',
			),
		);

		expect(evaluation.verificationBlockedParked).toBe(true);
		expect(evaluation.selfParkCause).toBe('live verification blocked');
		const feature = await store.readFeature(FEATURE_ID);
		expect(feature.status).toBe('blocked');
		expect(feature.blockingContext).toMatchObject({
			kind: 'blocked-verification',
			outputExcerpt: expect.stringContaining('the app did not answer'),
			reason: 'verification_blocked_self_parked',
			waitsOn: expect.stringContaining('live verification'),
		});
		expect(await parkIssues(store)).toEqual([]);
	});

	test('to blocked, for a build it could not do, names no check', async () => {
		const store = await makeStore('blocked-build');
		await agentLeaves(store, { status: 'blocked' });

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration('The vendor SDK this feature needs is not published yet.', 'in_progress'),
		);

		expect(evaluation.selfParkCause).toBe('the agent could not finish it by itself');
		const { blockingContext, status } = await store.readFeature(FEATURE_ID);
		expect(status).toBe('blocked');
		expect(blockingContext).toMatchObject({ kind: 'blocked-work' });
		expect(await parkIssues(store)).toEqual([]);
	});

	test.each([
		['a label', 'The vendor SDK is not published yet. The label "Verification skipped" stays.'],
		[
			'a block quote',
			'The vendor SDK is not published yet. The issue says:\n\n> I could not verify the page.',
		],
	])('to blocked, for a build, names no check that it only quotes: %s', async (name, text) => {
		const store = await makeStore(`blocked-quoted-${name.replace(' ', '-')}`);
		await agentLeaves(store, { status: 'blocked' });

		const evaluation = await evaluateFeatureCompletion(store, iteration(text, 'in_progress'));

		expect(evaluation.selfParkCause).toBe('the agent could not finish it by itself');
		const { blockingContext } = await store.readFeature(FEATURE_ID);
		expect(blockingContext).toMatchObject({
			kind: 'blocked-work',
			outputExcerpt: text.replace(/\s+/g, ' '),
		});
	});

	test('to blocked, for a check named beside a quotation and over two lines, names the check', async () => {
		const store = await makeStore('blocked-check-beside-quotation');
		await agentLeaves(store, { status: 'blocked' });

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration('Live verification of the "Save" button\nwas blocked.', 'in_progress'),
		);

		expect(evaluation.selfParkCause).toBe('live verification blocked');
	});

	test('to blocked without a reason still says what it waits on', async () => {
		const store = await makeStore('blocked-no-reason');
		await agentLeaves(store, { status: 'blocked' });

		const evaluation = await evaluateFeatureCompletion(store, iteration(undefined, 'backlog'));

		expect(evaluation.verificationBlockedParked).toBe(true);
		const { blockingContext } = await store.readFeature(FEATURE_ID);
		expect(blockingContext).toMatchObject({
			kind: 'blocked-work',
			outputExcerpt: 'Agent parked the feature without a stated reason.',
			waitsOn: expect.stringContaining('could not do by itself'),
		});
		expect(await parkIssues(store)).toEqual([]);
	});

	test.each([
		'The spec says "implement or remove"; the product owner has to decide which.',
		// A blocked check beside a question: the question must stay visible.
		'Browser verification was blocked, and I need a decision: keep the old route or drop it.',
		'Parked. The two criteria contradict each other.',
		'Live verification was blocked: the spec names two owners, and I need your call on which one wins.',
		'I was unable to verify the page: agent-browser is unavailable.',
	])('to waiting_approval stays waiting_approval, whatever its words: %s', async (text) => {
		const store = await makeStore(`decision-${Bun.hash(text)}`);
		await agentLeaves(store, { status: 'waiting_approval' });

		const evaluation = await evaluateFeatureCompletion(store, iteration(text, 'in_progress'));

		expect(evaluation.verificationBlockedParked).toBe(true);
		expect(evaluation.selfParkCause).toBe('left for a person to decide');
		const { blockingContext, status } = await store.readFeature(FEATURE_ID);
		expect(status).toBe('waiting_approval');
		expect(blockingContext).toMatchObject({ reason: 'decision_needed_self_parked' });
		expect(blockingContext).not.toHaveProperty('kind');
	});

	test('beside a completed marker is still a park, not a completion', async () => {
		const store = await makeStore('marker');
		await agentLeaves(store, { status: 'blocked' });

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration('Done.', 'in_progress', {
				featureId: FEATURE_ID,
				passes: true,
				status: 'completed',
			}),
		);

		expect(evaluation.shouldComplete).toBe(false);
		expect(evaluation.completionMarkerIgnored).toContain('a record the agent parked');
		expect(evaluation.verificationBlockedParked).toBe(true);
		expect(await parkIssues(store)).toEqual([]);
	});

	// Morticia #125952: the admission used to be read first, and blocked written over the question.
	test('to waiting_approval keeps its question beside a completed marker and an admission', async () => {
		const store = await makeStore('marker-decision-admission');
		await agentLeaves(store, { status: 'waiting_approval' });
		const marker = { featureId: FEATURE_ID, passes: true, status: 'completed' };

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration(
				`Keep the old route or drop it? I could not verify the page.\n\nAIDD_RESULT: ${JSON.stringify(marker)}`,
				'in_progress',
				marker,
			),
		);

		expect(evaluation.shouldComplete).toBe(false);
		expect(evaluation.verificationBlockedParked).toBe(true);
		expect(evaluation.selfParkCause).toBe('left for a person to decide');
		expect(evaluation.completionMarkerIgnored).toContain('a record the agent parked');
		const { blockingContext, passes, status } = await store.readFeature(FEATURE_ID);
		expect(status).toBe('waiting_approval');
		expect(passes).toBe(false);
		expect(blockingContext).toMatchObject({
			outputExcerpt: expect.stringContaining('Keep the old route or drop it?'),
			reason: 'decision_needed_self_parked',
		});
		expect(blockingContext).not.toHaveProperty('kind');
	});
});

describe('a record the agent did not park', () => {
	test('still at waiting_approval keeps its question when a completed marker admits a gap', async () => {
		const store = await makeStore('already-waiting-marker');
		const blockingContext = {
			commands: [],
			outputExcerpt: 'Keep the old route or drop it?',
			parkedAt: '2026-12-01T10:00:00.000Z',
			reason: 'decision_needed_self_parked',
		};
		await agentLeaves(store, { blockingContext, status: 'waiting_approval' });

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration('I could not verify the page.', 'waiting_approval', {
				featureId: FEATURE_ID,
				passes: true,
				status: 'completed',
			}),
		);

		expect(evaluation.shouldComplete).toBe(false);
		expect(evaluation.completionMarkerIgnored).toBeDefined();
		const feature: Feature = await store.readFeature(FEATURE_ID);
		expect(feature.status).toBe('waiting_approval');
		expect(feature.blockingContext).toEqual(blockingContext as Feature['blockingContext']);
	});

	test.each([
		['blocked', 'blocked'],
		['waiting_approval', 'waiting_approval'],
		['waiting_approval', 'blocked'],
		['awaiting_acceptance', 'blocked'],
	])('already %s at selection and now %s is no new park', async (before, after) => {
		const store = await makeStore(`already-${before}-${after}`);
		const blockingContext = {
			commands: ['bun run test'],
			kind: 'failed-gate',
			outputExcerpt: 'one test failed',
			parkedAt: '2026-12-01T10:00:00.000Z',
			reason: 'completion_requires_commit',
			waitsOn: 'A green run.',
		};
		await agentLeaves(store, { blockingContext, status: after });

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration('Live verification was blocked.', before),
		);

		expect(evaluation.verificationBlockedParked).toBe(false);
		const feature: Feature = await store.readFeature(FEATURE_ID);
		expect(feature.status).toBe(after);
		expect(feature.blockingContext).toEqual(blockingContext as Feature['blockingContext']);
	});

	test('one held for review keeps the pin of its branch', async () => {
		const store = await makeStore('held');
		const blockingContext = {
			held: { branch: 'aidd/run-1', head: 'abc', runId: 'run-1', worktree: 'wt' },
			kind: 'held-for-review',
			parkedAt: '2026-12-01T10:00:00.000Z',
			reason: 'held for review',
			waitsOn: 'aidd land',
		};
		await agentLeaves(store, { blockingContext, status: 'blocked' });

		const evaluation = await evaluateFeatureCompletion(
			store,
			iteration('Done.', 'in_progress'),
		);

		expect(evaluation.verificationBlockedParked).toBe(false);
		expect((await store.readFeature(FEATURE_ID)).blockingContext).toEqual(
			blockingContext as Feature['blockingContext'],
		);
	});
});

describe('what the agent is told', () => {
	const prompt = async (path: string): Promise<string> =>
		await readFile(join(rootDir, 'prompts', path), 'utf8');

	test('no launch text or carry-over note names waiting_approval for a check', () => {
		const appUrl = 'http://127.0.0.1:3210';
		for (const text of [
			flailingNudgeNote(),
			renderLaunchContext({ appUrl }) ?? '',
			renderLaunchContext({ appUrl, appUrlStatus: 'unreachable' }) ?? '',
		]) {
			expect(text).toContain('`blocked`');
			expect(text).not.toContain('waiting_approval');
		}
	});

	test.each(['validate.md', '_cli/native.md'])('%s parks a check as blocked', async (path) => {
		const text = await prompt(path);
		expect(text).toContain('blocked');
		expect(text).not.toContain('waiting_approval');
	});

	test.each(['coding.md', 'in-progress.md'])('%s keeps the two parks apart', async (path) => {
		const text = await prompt(path);
		const section = (from: string, to: string): string => {
			const start = text.indexOf(from);
			const end = text.indexOf(to, start);
			expect(start).toBeGreaterThan(-1);
			expect(end).toBeGreaterThan(start);
			return text.slice(start, end);
		};
		expect(section('**STOP-AND-PARK escape hatch', '**The other park')).toContain(
			'`"status": "blocked"`',
		);
		expect(section('**Blocked live verification', '**Shallow verification')).not.toContain(
			'waiting_approval',
		);
		expect(section('**If a feature cannot be implemented**', '2. ')).toContain(
			'`"status": "blocked"`',
		);
		expect(section('**If a feature requires a product decision**', '2. ')).toContain(
			'`"status": "waiting_approval"`',
		);
		expect(section('- Invent new status values', '\n')).toContain(
			'`backlog`, `in_progress`, `completed`, `blocked`, `waiting_approval`',
		);
	});

	test('the blockingContext the shared text shows makes a blocked record valid', async () => {
		const text = await prompt('_common/testing-requirements.md');
		const example = /```json\n("blockingContext": \{[\s\S]*?\n\})\n```/.exec(text)?.[1];
		expect(example).toBeDefined();
		const store = await makeStore('example');
		await agentLeaves(store, { ...JSON.parse(`{${example}}`), status: 'blocked' });
		expect(await parkIssues(store)).toEqual([]);
	});
});
