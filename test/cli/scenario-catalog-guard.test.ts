import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { OrchestratorDeps, RunAccumulator } from '../../cli/src/orchestrator/run/types.ts';

import { captureFeatureCompletionSnapshot } from '../../cli/src/orchestrator/run/feature-scope.ts';
import { runEndGuardFindings } from '../../cli/src/orchestrator/run/run-end-guard-findings.ts';
import {
	pushScenarioCatalogRestorations,
	scenarioCatalogRestoredMarker,
	scenarioCatalogUncheckedMarker,
} from '../../cli/src/orchestrator/run/scenario-catalog-guard.ts';
import { testTempDir } from '../_helpers/temp.ts';

// An agent edits .aidd/testing-scenarios.md directly, so keeping existing scenarios is enforced
// after each iteration. These cases make the edits artifact runs made on 2026-11-28 (Steward
// #72805): drop a scenario, drop a named value, shorten one. A change listed with its old number
// and a reason under "Corrected or retired scenarios:" in the run's changelog entry stands. The
// parsing itself is covered in scenario-catalog-parse.test.ts.

const CATALOG = [
	'# Testing Scenarios: Demo',
	'',
	'## Scenarios',
	'',
	'1. Verify `demo --help` documents every flag and an unknown flag exits `2` before any agent',
	'   starts.',
	'2. Verify `demo export --format csv` writes one row per record and refuses an empty selection.',
	'3. Verify the dashboard lists every project and keeps the filter after a reload.',
	'',
	'---',
	'',
	'## Post-Test Procedure',
	'',
	'- Record results.',
	'',
].join('\n');

const CHANGELOG = '## [2026-11-27] - Earlier work\n\nDid things.\n';

async function project(catalog = CATALOG): Promise<{ dir: string; store: FileAiddStore }> {
	const dir = await testTempDir('aidd-scenario-guard-');
	await mkdir(join(dir, '.aidd'), { recursive: true });
	await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), catalog);
	await writeFile(join(dir, '.aidd', 'CHANGELOG.md'), CHANGELOG);
	return { dir, store: new FileAiddStore(dir) };
}

function freshAcc(): RunAccumulator {
	return {
		destroyedLeasedFeatures: [],
		pendingCarryoverNotes: [],
		runId: 'run_test_1',
	} as unknown as RunAccumulator;
}

async function runGuard(
	dir: string,
	store: FileAiddStore,
	edit: { catalog: (text: string) => string; changelog?: string; original?: string },
) {
	const before = await captureFeatureCompletionSnapshot(store);
	await writeFile(
		join(dir, '.aidd', 'testing-scenarios.md'),
		edit.catalog(edit.original ?? CATALOG),
	);
	if (edit.changelog !== undefined) {
		await writeFile(join(dir, '.aidd', 'CHANGELOG.md'), `${edit.changelog}\n${CHANGELOG}`);
	}
	const acc = freshAcc();
	await pushScenarioCatalogRestorations(
		acc,
		{ store } as unknown as OrchestratorDeps,
		before.scenarioCatalog,
	);
	const live = await readFile(join(dir, '.aidd', 'testing-scenarios.md'), 'utf8');
	return { acc, live };
}

async function archived(dir: string): Promise<string[]> {
	const folder = join(dir, '.aidd', 'reports', 'artifact-refresh');
	const names = await readdir(folder).catch(() => []);
	return Promise.all(names.map((name) => readFile(join(folder, name), 'utf8')));
}

const restorations = (acc: RunAccumulator) =>
	(acc.scenarioCatalogFindings ?? []).flatMap((item) =>
		item.kind === 'restored' ? [item.losses] : [],
	);

const dropTwo = (text: string): string => text.replace(/^2\. .*\n/m, '').replace(/^3\./m, '2.');

describe('scenario catalogue guard', () => {
	test('an omitted scenario puts the catalogue back and keeps the rejected one', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, { catalog: dropTwo });

		expect(live).toBe(CATALOG);
		expect(await archived(dir)).toEqual([dropTwo(CATALOG)]);
		const losses = restorations(acc)[0] ?? [];
		expect(losses.map((loss) => `${loss.id} ${loss.kind}`)).toContain('3 omitted');
		expect(acc.pendingCarryoverNotes.join('\n')).toContain('Corrected or retired scenarios:');
	});

	test('a scenario that lost a named value is changed and restored', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) =>
				text.replace('`demo export --format csv`', 'the CSV export and more'),
		});

		expect(live).toBe(CATALOG);
		expect(restorations(acc)).toEqual([
			[{ id: '2', kind: 'changed', lostValues: ['demo export --format csv'] }],
		]);
	});

	test('a scenario that only got shorter is changed and restored', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) => text.replace(' and keeps the filter after a reload', ''),
		});

		expect(live).toBe(CATALOG);
		expect(restorations(acc)).toEqual([[{ id: '3', kind: 'changed', lostValues: [] }]]);
	});

	test('a same-number rewrite as long as the original is restored', async () => {
		const { dir, store } = await project();
		const generic = 'behaves correctly in every situation a user might hit';
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) => text.replace('keeps the filter after a reload', generic),
		});

		expect(live).toBe(CATALOG);
		expect(restorations(acc)).toEqual([[{ id: '3', kind: 'changed', lostValues: [] }]]);
	});

	test('only the undocumented scenario goes back, and the entry and the summary say so', async () => {
		const { dir, store } = await project();
		const corrected = (text: string): string =>
			text
				.replace('refuses an empty selection', 'allows an empty selection')
				.replace('a reload.\n', 'a reload.\n4. Verify the new import.\n');
		const entry =
			'## [2026-11-28] - Import\n\n- Corrected scenario 1.\n\nCorrected or retired scenarios:\n\n' +
			'- 2: allows an empty selection, because src/export.ts writes a header row\n';
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) => corrected(text).replace('documents every flag', 'works'),
			changelog: entry,
		});

		expect(live).toBe(corrected(CATALOG));
		expect(restorations(acc)).toEqual([[{ id: '1', kind: 'changed', lostValues: [] }]]);
		const kept = '.aidd/reports/artifact-refresh/testing-scenarios-rejected-run_test_1.md';
		const summary = runEndGuardFindings(acc)[0] ?? '';
		expect(summary).toContain('put only these scenarios back');
		expect(summary).toContain('1 changed');
		expect(summary).toContain(kept);
		const changelog = await readFile(join(dir, '.aidd', 'CHANGELOG.md'), 'utf8');
		const [own = '', earlier = ''] = changelog.split(/(?=## \[2026-11-27\])/);
		expect(own).toContain('**Taken back by aidd:** it put scenario 1 back in');
		expect(own).toContain(kept);
		expect(earlier).toBe(CHANGELOG);
	});

	test('a catalogue that can not be told apart goes back whole, and the summary says so', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) => dropTwo(text).replace('a reload.\n', 'a reload.\n3. Verify more.\n'),
			changelog: '## [2026-11-28] - Cleanup\n\n- Retired a scenario.\n',
		});

		expect(live).toBe(CATALOG);
		expect(runEndGuardFindings(acc)[0]).toContain(
			'put the whole earlier .aidd/testing-scenarios.md back',
		);
		const changelog = await readFile(join(dir, '.aidd', 'CHANGELOG.md'), 'utf8');
		expect(changelog).toContain(
			'every change of this run to it undone, since scenario 2, 3 changed',
		);
	});

	test('a retirement listed with its number and a reason stands', async () => {
		const { dir, store } = await project();
		const changelog = [
			'## [2026-11-28] - Project artifact refresh',
			'',
			'Corrected or retired scenarios:',
			'',
			'- 2: retired the CSV export, because src/export.ts was removed in 4.0',
			'- 3: renumbered from 3 to 2, because scenario 2 was retired',
		].join('\n');
		const { acc, live } = await runGuard(dir, store, { catalog: dropTwo, changelog });

		expect(live).toBe(dropTwo(CATALOG));
		expect(acc.scenarioCatalogFindings).toBeUndefined();
		expect(await archived(dir)).toEqual([]);
	});

	test('a later run documenting under the same heading is recognised too', async () => {
		const { dir, store } = await project();
		const earlier =
			'## [2026-11-26] - First refresh\n\nCorrected or retired scenarios:\n\n' +
			'- 1: reworded, because the flag was renamed\n';
		await writeFile(join(dir, '.aidd', 'CHANGELOG.md'), `${earlier}\n${CHANGELOG}`);
		const before = await captureFeatureCompletionSnapshot(store);
		const corrected = CATALOG.replace(' and keeps the filter after a reload', '');
		await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), corrected);
		const later =
			'## [2026-11-28] - Second refresh\n\nCorrected or retired scenarios:\n\n' +
			'- 3: dropped the filter clause, because src/filter.ts was removed\n';
		await writeFile(join(dir, '.aidd', 'CHANGELOG.md'), `${later}\n${earlier}\n${CHANGELOG}`);
		const acc = freshAcc();
		await pushScenarioCatalogRestorations(
			acc,
			{ store } as unknown as OrchestratorDeps,
			before.scenarioCatalog,
		);

		expect(await readFile(join(dir, '.aidd', 'testing-scenarios.md'), 'utf8')).toBe(corrected);
		expect(acc.scenarioCatalogFindings).toBeUndefined();
	});

	test('an item with no reason, or a bare because, does not count as documented', async () => {
		for (const items of [
			'- 2: removed\n- 3: renumbered',
			'- 2: removed, because\n- 3: x because .',
		]) {
			const { dir, store } = await project();
			const { live } = await runGuard(dir, store, {
				catalog: dropTwo,
				changelog: `Corrected or retired scenarios:\n${items}`,
			});

			expect(live).toBe(CATALOG);
		}
	});

	test('a dropped table row is restored, and a documented one stands', async () => {
		const table = [
			'| Id  | Scenario                          | Expected            |',
			'| --- | --------------------------------- | ------------------- |',
			'| S1  | Launch with the default config    | 75 rows appear      |',
			'| S2  | Type `aidd` in Find a repository  | Only matches remain |',
			'',
		].join('\n');
		const dropS2 = (text: string): string => text.replace(/^\| S2 .*\n/m, '');
		const first = await project(table);
		const restored = await runGuard(first.dir, first.store, {
			catalog: dropS2,
			original: table,
		});
		expect(restored.live).toBe(table);
		expect(restorations(restored.acc)[0]?.[0]?.id).toBe('s2');

		const second = await project(table);
		const kept = await runGuard(second.dir, second.store, {
			catalog: dropS2,
			changelog: 'Corrected or retired scenarios:\n- S2: retired, because Find was removed',
			original: table,
		});
		expect(kept.live).toBe(dropS2(table));
	});

	test('a catalogue the guard cannot read is reported unchecked, never passed', async () => {
		const prose = '# Scenarios\n\nOpen the app and try everything.\n';
		const { dir, store } = await project(prose);
		const { acc, live } = await runGuard(dir, store, {
			catalog: () => '# Scenarios\n',
			original: prose,
		});

		expect(live).toBe('# Scenarios\n');
		expect(acc.scenarioCatalogFindings?.[0]?.kind).toBe('unchecked');
		expect(runEndGuardFindings(acc)[0]).toStartWith(scenarioCatalogUncheckedMarker);
	});

	test('a read failure reaches the run summary and the next prompt', async () => {
		const acc = freshAcc();
		await pushScenarioCatalogRestorations(
			acc,
			{ store: { projectDir: '' } } as unknown as OrchestratorDeps,
			{
				catalog: null,
				changelog: null,
				error: 'EACCES: permission denied',
			},
		);

		expect(runEndGuardFindings(acc)[0]).toContain('EACCES: permission denied');
		expect(acc.pendingCarryoverNotes[0]).toContain('could not check');
	});

	test('appended scenarios, a deleted catalogue and a missing one', async () => {
		const appended = await project();
		const add = (text: string): string =>
			text.replace('\n\n---', '\n4. Verify the new import refuses a file over 10 MB.\n\n---');
		const kept = await runGuard(appended.dir, appended.store, { catalog: add });
		expect(kept.live).toBe(add(CATALOG));
		expect(kept.acc.scenarioCatalogFindings).toBeUndefined();

		const deleted = await project();
		const before = await captureFeatureCompletionSnapshot(deleted.store);
		await Bun.file(join(deleted.dir, '.aidd', 'testing-scenarios.md')).delete();
		const acc = freshAcc();
		await pushScenarioCatalogRestorations(
			acc,
			{ store: deleted.store } as unknown as OrchestratorDeps,
			before.scenarioCatalog,
		);
		expect(await readFile(join(deleted.dir, '.aidd', 'testing-scenarios.md'), 'utf8')).toBe(
			CATALOG,
		);
		const summary = runEndGuardFindings(acc)[0] ?? '';
		expect(summary).toContain(
			'the run deleted .aidd/testing-scenarios.md, and aidd restored it',
		);
		expect(summary).toMatch(/: 1 omitted .*; 2 omitted .*; 3 omitted$/);
		expect(acc.pendingCarryoverNotes.join()).toContain("No copy of that iteration's version");
		expect(summary + acc.pendingCarryoverNotes.join()).not.toMatch(/is kept at|null/);

		const dir = await testTempDir('aidd-scenario-guard-');
		await mkdir(join(dir, '.aidd'), { recursive: true });
		const none = await captureFeatureCompletionSnapshot(new FileAiddStore(dir));
		await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), CATALOG);
		const untouched = freshAcc();
		await pushScenarioCatalogRestorations(
			untouched,
			{ store: new FileAiddStore(dir) } as unknown as OrchestratorDeps,
			none.scenarioCatalog,
		);
		expect(untouched.scenarioCatalogFindings).toBeUndefined();
	});

	test('the run summary names the restore', async () => {
		const { dir, store } = await project();
		const { acc } = await runGuard(dir, store, { catalog: dropTwo });
		const parts = runEndGuardFindings(acc);

		expect(parts).toHaveLength(1);
		expect(parts[0]).toStartWith(scenarioCatalogRestoredMarker);
		expect(parts[0]).toContain('3 omitted');
		expect(parts[0]).toContain(
			'.aidd/reports/artifact-refresh/testing-scenarios-rejected-run_test_1.md',
		);
	});
});
