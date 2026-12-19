import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import {
	approveFeature,
	type FeatureContext,
	updateFeatureStatus,
} from '../../backend/src/services/project/features.ts';
import { toWebFeatureStatusEntries } from '../../backend/src/services/project/listings/featureMappers.ts';
import { HttpError } from '../../backend/src/services/errors.ts';
import { testTempDir } from '../_helpers/temp.ts';

// blocked-status-for-condition-parked-records and awaiting-acceptance-status: what the panel may
// do with a record a run parked on a named condition, or one that waits for a person's acceptance.

const blocked = {
	blockingContext: {
		commands: [],
		kind: 'flailing',
		outputExcerpt: '',
		parkedAt: '2026-12-19T00:00:00.000Z',
		reason: 'flailing',
		waitsOn: 'A person decides: return the record to backlog, revise it, or drop it.',
	},
	dependencies: [],
	id: 'stuck',
	passes: false,
	status: 'blocked',
	title: 'Stuck',
};

const acceptanceContext = {
	acceptor: 'Phillip',
	commits: ['e7d331e'],
	gate: 'smoke:qc:fast 8/8',
	owed: 'native acceptance in the Codex CLI',
};

const awaiting = {
	acceptanceContext,
	dependencies: [],
	id: 'shipped',
	passes: false,
	status: 'awaiting_acceptance',
	title: 'Shipped',
};

async function contextWith(record: Record<string, unknown>): Promise<FeatureContext> {
	const projectDir = await testTempDir('aidd-parked-panel-');
	const dir = join(projectDir, '.aidd', 'features', String(record['id']));
	await mkdir(dir, { recursive: true });
	await Bun.write(join(dir, 'feature.json'), JSON.stringify(record));
	const store = new FileAiddStore(projectDir);
	return { resolveDiscoveredProject: async () => projectDir, storeForProject: async () => store };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
	try {
		await promise;
	} catch (err) {
		if (err instanceof HttpError) return err;
		throw err;
	}
	throw new Error('expected a refusal');
}

const noRuns = () => Promise.resolve(false);

describe('the panel and a blocked record', () => {
	test('approve answers 409: a blocked record is not waiting on approval', async () => {
		const context = await contextWith(blocked);
		const approval = { decision: null, decisionRequired: false };
		const err = await refusal(approveFeature(context, 'p', 'stuck', approval));
		expect(err.status).toBe(409);
	});

	test('returning it to backlog is the decision it waits on, and drops the park', async () => {
		const context = await contextWith(blocked);
		const updated = await updateFeatureStatus(context, 'p', 'stuck', 'backlog', noRuns);
		expect(updated.status).toBe('backlog');
		expect(updated.blockingContext).toBeUndefined();
	});

	test('deferring it keeps the park, and completing it inline is refused', async () => {
		const context = await contextWith(blocked);
		const err = await refusal(updateFeatureStatus(context, 'p', 'stuck', 'completed', noRuns));
		expect(err.status).toBe(409);
		const deferred = await updateFeatureStatus(context, 'p', 'stuck', 'deferred', noRuns);
		expect(deferred.status).toBe('deferred');
		expect(deferred.blockingContext?.waitsOn).toBe(blocked.blockingContext.waitsOn);
	});
});

describe('the panel and a record awaiting acceptance', () => {
	test('approve and every inline status change answer 409, and the record is unchanged', async () => {
		const context = await contextWith(awaiting);
		const approval = { decision: null, decisionRequired: false };
		expect((await refusal(approveFeature(context, 'p', 'shipped', approval))).status).toBe(409);
		for (const status of ['completed', 'backlog', 'deferred']) {
			const err = await refusal(updateFeatureStatus(context, 'p', 'shipped', status, noRuns));
			expect(err.status).toBe(409);
			expect(err.message).toContain('aidd records close --accepted-by');
		}
		const store = await context.storeForProject('p');
		expect(await store.readFeature('shipped')).toMatchObject({
			acceptanceContext,
			status: 'awaiting_acceptance',
		});
	});

	test('a record still carrying its acceptanceContext is never completed inline', async () => {
		const context = await contextWith({ ...awaiting, status: 'backlog' });
		const err = await refusal(
			updateFeatureStatus(context, 'p', 'shipped', 'completed', noRuns),
		);
		expect(err.status).toBe(409);
	});

	test('the queue row says who accepts it and what they owe', () => {
		const [shipped, stuck] = toWebFeatureStatusEntries([awaiting as never, blocked as never]);
		expect(shipped?.waitsOn).toBe('Phillip: native acceptance in the Codex CLI');
		expect(stuck?.waitsOn).toBe(blocked.blockingContext.waitsOn);
	});
});
