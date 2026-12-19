import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { stoppedForPerson } from '../../backend/src/services/pipeline/personNeeded.ts';
import {
	approveFeature,
	type FeatureContext,
	updateFeatureStatus,
} from '../../backend/src/services/project/features.ts';
import { toWebFeatureStatusEntries } from '../../backend/src/services/project/listings/featureMappers.ts';
import { HttpError } from '../../backend/src/services/errors.ts';
import { testTempDir } from '../_helpers/temp.ts';

// worktree-run-holds-branch-for-review: a record held for review moves on only through aidd land
// and aidd records change, and a held run is never relaunched from main.

const head = 'c'.repeat(40);
const heldRecord = {
	blockingContext: {
		held: { branch: 'aidd/run-r1', head, runId: 'r1', worktree: 'D:/wt/r1' },
		kind: 'held-for-review',
		parkedAt: '2026-12-17T00:00:00.000Z',
		reason: 'held for review',
		waitsOn: 'aidd land of branch aidd/run-r1',
	},
	dependencies: [],
	id: 'held-feature',
	passes: false,
	status: 'blocked',
	title: 'Held feature',
};

async function contextWith(record: Record<string, unknown>): Promise<FeatureContext> {
	const projectDir = await testTempDir('aidd-held-panel-');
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

describe('the panel refuses to move a held record', () => {
	test('approve answers 409 and names the branch, head and next steps', async () => {
		const context = await contextWith(heldRecord);
		const err = await refusal(
			approveFeature(context, 'p', 'held-feature', {
				decision: null,
				decisionRequired: false,
			}),
		);
		expect(err.status).toBe(409);
		expect(err.message).toContain(`aidd/run-r1 at ${head}`);
		expect(err.message).toContain('aidd land');
		// True for a session's hold too, whose land command its report gives once it ends.
		expect(err.message).toContain('for a pipeline session, the command its report gives');
		expect(err.message).toContain('aidd records change');
	});

	test('an inline status change answers 409, and the record is unchanged', async () => {
		// A record held before `blocked` existed is still waiting_approval until its one-time move.
		for (const record of [heldRecord, { ...heldRecord, status: 'waiting_approval' }]) {
			const context = await contextWith(record);
			for (const status of ['backlog', 'deferred']) {
				const err = await refusal(
					updateFeatureStatus(context, 'p', 'held-feature', status, () =>
						Promise.resolve(false),
					),
				);
				expect(err.status).toBe(409);
			}
			const store = await context.storeForProject('p');
			expect((await store.readFeature('held-feature')).status).toBe(record.status);
		}
	});

	test('a waiting record that is not held still approves', async () => {
		const { blockingContext: _held, ...plain } = heldRecord;
		const context = await contextWith({
			...plain,
			id: 'plain-feature',
			status: 'waiting_approval',
		});
		const approved = await approveFeature(context, 'p', 'plain-feature', {
			decision: null,
			decisionRequired: false,
		});
		expect(approved.status).toBe('backlog');
	});

	test('the listing names the branch a held record waits on', () => {
		const [held, plain] = toWebFeatureStatusEntries([
			heldRecord as never,
			{ ...heldRecord, blockingContext: undefined, id: 'z-plain' } as never,
		]);
		expect(held?.heldBranch).toBe('aidd/run-r1');
		expect(held?.waitsOn).toBe('aidd land of branch aidd/run-r1');
		expect(plain).not.toHaveProperty('heldBranch');
	});
});

describe('stoppedForPerson', () => {
	test('a held run needs a person whatever it stopped with, and so does any parked run', () => {
		const held = { worktreeMergeStatus: 'held' };
		expect(
			stoppedForPerson({ ...held, status: 'completed', stopReason: 'flailing' }, false),
		).toBe(true);
		expect(stoppedForPerson({ ...held, status: 'failed', stopReason: 'flailing' }, false)).toBe(
			true,
		);
		for (const stopReason of [
			'held_for_review',
			'merge_conflict_parked',
			'metadata_conflict_parked',
		]) {
			expect(stoppedForPerson({ status: 'failed', stopReason }, false)).toBe(true);
		}
		expect(stoppedForPerson({ status: 'failed', stopReason: 'flailing' }, false)).toBe(false);
		expect(
			stoppedForPerson(
				{ status: 'failed', stopReason: 'flailing', worktreeMergeStatus: 'merged' },
				false,
			),
		).toBe(false);
	});
});
