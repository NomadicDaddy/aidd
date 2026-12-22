import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature } from '../../shared/src/metadata/features.ts';

import {
	selectFeatureCandidates,
	summarizeFeatures,
	validateFeatureContract,
} from '../../shared/src/metadata/features.ts';
import { statusContextIssues } from '../../shared/src/metadata/features/status-context.ts';
import { planChange, planClose } from '../../shared/src/metadata/records/plan-change.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { validatePlan } from '../../shared/src/metadata/records/validate.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import { NOW, recordsProject } from '../_helpers/records-project.ts';

const PARK = {
	commands: [],
	outputExcerpt: '',
	parkedAt: '2026-12-19T00:00:00.000Z',
	reason: 'flailing',
};
const ACCEPTANCE_CONTEXT = {
	acceptor: 'Phillip',
	commits: ['e7d331e'],
	gate: 'smoke:qc:fast 8/8',
	owed: 'native acceptance in the Codex CLI',
};

function messages(feature: Feature): string[] {
	return statusContextIssues(feature, feature.id).map((issue) => issue.message);
}

describe('feature statuses: blocked and awaiting_acceptance', () => {
	test('blocked needs a known kind and a waitsOn sentence', () => {
		const base = { id: 'stuck', passes: false, status: 'blocked' } as Feature;
		expect(messages(base)).toEqual([expect.stringMatching(/kind is one of/u)]);
		const noWaitsOn = { ...base, blockingContext: { ...PARK, kind: 'flailing' } } as Feature;
		expect(messages(noWaitsOn)).toEqual([expect.stringMatching(/waitsOn sentence/u)]);
		const blank = { ...base, blockingContext: { ...PARK, kind: 'flailing', waitsOn: ' ' } };
		expect(messages(blank as Feature)).toHaveLength(1);
		const valid = {
			...base,
			blockingContext: { ...PARK, kind: 'flailing', waitsOn: 'Phillip.' },
		};
		expect(messages(valid as Feature)).toEqual([]);
		const unknown = { ...base, blockingContext: { ...PARK, kind: 'nope', waitsOn: 'x' } };
		expect(messages(unknown as Feature)).toHaveLength(1);
	});

	test('a record parked before these statuses, waiting_approval with no kind, stays valid', () => {
		const legacy = {
			blockingContext: PARK,
			id: 'old-park',
			passes: false,
			status: 'waiting_approval',
		} as Feature;
		expect(messages(legacy)).toEqual([]);
		const issues = validateFeatureContract(legacy, NOW.getTime()).map((issue) => issue.message);
		expect(issues.filter((message) => /status|blocked|kind|waitsOn/iu.test(message))).toEqual(
			[],
		);
	});

	test('awaiting_acceptance needs its context, and completion then needs the acceptance', () => {
		const waiting = { id: 'shipped', passes: false, status: 'awaiting_acceptance' } as Feature;
		expect(messages(waiting)).toEqual([expect.stringMatching(/needs an acceptanceContext/u)]);
		expect(messages({ ...waiting, acceptanceContext: ACCEPTANCE_CONTEXT })).toEqual([]);
		const completed = {
			...waiting,
			acceptanceContext: ACCEPTANCE_CONTEXT,
			passes: true,
			status: 'completed',
		} as Feature;
		expect(messages(completed)).toEqual([expect.stringMatching(/acceptance it was given/u)]);
		const accepted = { ...completed, acceptance: { at: 'x', by: 'Phillip', evidence: '#1' } };
		expect(messages(accepted)).toEqual([]);
	});

	test('no run selects either status, and the stats count each on its own', () => {
		const features = [
			{ id: 'open', passes: false, status: 'backlog' },
			{
				blockingContext: { ...PARK, kind: 'flailing', waitsOn: 'x' },
				id: 'stuck',
				passes: false,
				status: 'blocked',
			},
			{
				acceptanceContext: ACCEPTANCE_CONTEXT,
				id: 'shipped',
				passes: false,
				status: 'awaiting_acceptance',
			},
		] as Feature[];
		expect(selectFeatureCandidates(features).map((feature) => feature.id)).toEqual(['open']);
		expect(summarizeFeatures(features)).toMatchObject({
			awaitingAcceptance: 1,
			blocked: 1,
			failing: 1,
			open: 3,
			waitingApproval: 0,
		});
	});

	test('the store refuses a blocked record without waitsOn and a completion owed acceptance', async () => {
		const store = new FileAiddStore(await recordsProject());
		const pin = await store.readFeature('pin-notes');
		await expect(
			store.writeFeature({
				...pin,
				blockingContext: { ...PARK, kind: 'flailing' },
				status: 'blocked',
			}),
		).rejects.toThrow(/waitsOn sentence/u);
		await expect(
			store.writeFeature({
				...pin,
				acceptanceContext: ACCEPTANCE_CONTEXT,
				passes: true,
				status: 'completed',
			}),
		).rejects.toThrow(/acceptance it was given/u);
		expect((await store.readFeature('pin-notes')).status).toBe('backlog');
	});
});

describe('aidd records with acceptance', () => {
	async function awaitingProject(): Promise<string> {
		const project = await recordsProject();
		const snapshot = await readProjectSnapshot(project);
		const plan = planChange(
			snapshot,
			{
				feature: 'pin-notes',
				set: { acceptanceContext: ACCEPTANCE_CONTEXT, status: 'awaiting_acceptance' },
			},
			NOW,
		);
		expect((await validatePlan(snapshot, plan.changes)).introduced).toEqual([]);
		const path = join(project, '.aidd', 'features', 'pin-notes', 'feature.json');
		await writeFile(path, plan.changes[0]?.after ?? '');
		return project;
	}

	test('close of a record awaiting acceptance needs --accepted-by and --evidence, and keeps both', async () => {
		const snapshot = await readProjectSnapshot(await awaitingProject());
		const close = { commit: 'e7d331e', feature: 'pin-notes' };
		expect(() => planClose(snapshot, close, NOW)).toThrow(/waits for acceptance/u);
		expect(() => planClose(snapshot, { ...close, acceptedBy: 'Phillip' }, NOW)).toThrow(
			/--accepted-by and --evidence/u,
		);
		const plan = planClose(
			snapshot,
			{ ...close, acceptedBy: 'Phillip', evidence: 'room #108100' },
			NOW,
		);
		const record = JSON.parse(plan.changes[0]?.after ?? '{}') as Record<string, unknown>;
		expect(record).toMatchObject({
			acceptance: { at: NOW.toISOString(), by: 'Phillip', evidence: 'room #108100' },
			acceptanceContext: ACCEPTANCE_CONTEXT,
			passes: true,
			status: 'completed',
		});
		expect((record.notes as string[]).at(-1)).toBe(
			'2026-12-07: completed in e7d331e, accepted by Phillip.',
		);
		expect((await validatePlan(snapshot, plan.changes)).introduced).toEqual([]);
	});

	test('the acceptance flags are refused for a record that never waited for acceptance', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		expect(() =>
			planClose(
				snapshot,
				{ acceptedBy: 'Phillip', commit: 'e7d331e', evidence: 'x', feature: 'pin-notes' },
				NOW,
			),
		).toThrow(/does not wait for acceptance/u);
	});

	test('an intermediate move keeps the context, and a change to completed cannot skip acceptance', async () => {
		const snapshot = await readProjectSnapshot(await awaitingProject());
		const reopened = planChange(
			snapshot,
			{ feature: 'pin-notes', set: { status: 'in_progress' } },
			NOW,
		);
		const record = JSON.parse(reopened.changes[0]?.after ?? '{}') as Record<string, unknown>;
		expect(record.acceptanceContext).toEqual(ACCEPTANCE_CONTEXT);
		const skipped = planChange(
			snapshot,
			{ feature: 'pin-notes', set: { passes: true, status: 'completed' } },
			NOW,
		);
		const introduced = (await validatePlan(snapshot, skipped.changes)).introduced;
		expect(introduced.join('\n')).toMatch(/acceptance it was given/u);
	});
});
