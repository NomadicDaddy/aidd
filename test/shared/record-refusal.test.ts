import { beforeAll, describe, expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type Feature, selectFeatureCandidates } from 'aidd-shared/metadata/features';
import { checkNamedRecord, namedRecord, recordRefusal } from 'aidd-shared/metadata/record-refusal';
import { evaluateRoadmapCodingGate } from 'aidd-shared/metadata/roadmap';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { buildableRecords, refusalCases, seedRefusalProject } from '../_helpers/record-refusals.ts';
import { testTempDir } from '../_helpers/temp.ts';

let store: FileAiddStore;
beforeAll(async () => {
	const projectDir = await testTempDir('aidd-record-refusal-');
	await seedRefusalProject(projectDir);
	store = new FileAiddStore(projectDir);
});

describe('whether a named record can be built', () => {
	for (const { directory, kind, sentence } of refusalCases) {
		test(`${directory} is refused as ${kind}, by directory and by id`, async () => {
			const names = directory === 'missing' ? [directory] : [directory, `id-${directory}`];
			for (const name of names) {
				const { refusal } = await checkNamedRecord(store, name);
				expect(refusal).toEqual({ kind, record: directory, sentence });
			}
		});
	}

	test('it answers for every record exactly as selection does', async () => {
		const features = await store.listFeatures({ includeAudit: true });
		const roadmap = await store.readRoadmap();
		const gate = evaluateRoadmapCodingGate(roadmap, features);
		const selectable = selectFeatureCandidates(features, { includeAudit: true })
			.map((feature) => feature.directory ?? feature.id)
			.filter((directory) => gate.allowedFeatureDirectories.includes(directory));
		const accepted = features
			.map((feature) => feature.directory ?? feature.id)
			.filter((directory) => recordRefusal(directory, features, { roadmap }) === undefined);
		expect(accepted.sort()).toEqual(selectable.sort());
		expect(accepted).toEqual(buildableRecords);
		// Every record is one of the cases, so a new reason can't be left out of both.
		const refused = refusalCases.map((one) => one.directory as string);
		const known = [...buildableRecords, ...refused.filter((one) => one !== 'missing')];
		expect(features.map((feature) => feature.directory ?? '').sort()).toEqual(known.sort());
	});

	test('every status and flag gets the same answer from both', () => {
		const statuses = [
			undefined,
			'approved',
			'awaiting_acceptance',
			'backlog',
			'completed',
			'deferred',
			'in_progress',
			'waiting_approval',
		] as const;
		const roadmap = {
			features: { a: { milestone: 'v1.0' }, b: { milestone: 'v1.0' } },
			milestones: { 'v1.0': { priority: 1 } },
		};
		const compared: string[] = [];
		for (const status of statuses)
			for (const passes of [true, false])
				for (const open of [true, false]) {
					const a = { dependencies: ['b'], directory: 'a', id: 'a', passes, status };
					const done = { directory: 'b', id: 'b', passes: !open, status: 'completed' };
					const features = [a, done] as Feature[];
					const picked = selectFeatureCandidates(features).some((one) => one.id === 'a');
					const refusal = recordRefusal('a', features, { roadmap });
					const label = `${status} passes=${passes} open=${open}`;
					expect({ label, picked }).toEqual({ label, picked: refusal === undefined });
					if (picked) compared.push(label);
				}
		expect(compared).toContain('backlog passes=false open=false');
	});

	test('a deferred record is refused as deferred, whichever milestone is active', () => {
		const deferred = { directory: 'a', id: 'a', passes: false, status: 'deferred' };
		const roadmap = {
			features: { a: { milestone: 'v1.0' }, b: { milestone: 'v2.0' } },
			milestones: { 'v1.0': { priority: 1 }, 'v2.0': { priority: 2 } },
		};
		const finished = { directory: 'b', id: 'b', passes: true, status: 'completed' };
		const open = { ...finished, passes: false, status: 'backlog' };
		for (const [other, active] of [
			[finished, null],
			[open, 'v2.0'],
		] as const) {
			const features = [deferred, other] as Feature[];
			expect(evaluateRoadmapCodingGate(roadmap, features).activeMilestone).toBe(active);
			expect(recordRefusal('a', features, { roadmap })).toEqual({
				kind: 'parked',
				record: 'a',
				sentence:
					"Record 'a' is parked with status 'deferred' and waits for: its owner to take it up again.",
			});
		}
	});

	test('a project without a roadmap is judged by the one its first run would write', async () => {
		const projectDir = await testTempDir('aidd-record-refusal-roadmap-');
		await seedRefusalProject(projectDir);
		const path = join(projectDir, '.aidd', 'roadmap.json');
		await rm(path);
		const own = new FileAiddStore(projectDir);
		expect((await checkNamedRecord(own, 'buildable')).refusal).toBeUndefined();
		expect(await Bun.file(path).exists()).toBe(false);
		await writeFile(path, '{ not json');
		const { refusal } = await checkNamedRecord(own, 'buildable');
		expect(refusal?.kind).toBe('roadmap');
		expect(refusal?.sentence).toStartWith(
			'Roadmap gate blocked coding: roadmap.json is invalid',
		);
	});
});

describe('what names a record', () => {
	const id = (value: string) => ({ field: 'id', value });

	test('--feature and one literal id filter do', () => {
		expect(namedRecord({ feature: 'x', filters: [] })).toBe('x');
		expect(namedRecord({ filters: [id('x')] })).toBe('x');
	});

	test('nothing, a wildcard, another field and two ids don’t', () => {
		expect(namedRecord({ feature: '', filters: [] })).toBeUndefined();
		expect(namedRecord({ filters: [id('x-*')] })).toBeUndefined();
		expect(namedRecord({ filters: [{ field: 'status', value: 'backlog' }] })).toBeUndefined();
		expect(namedRecord({ filters: [id('x'), id('y')] })).toBeUndefined();
	});
});
