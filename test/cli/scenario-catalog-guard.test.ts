import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { OrchestratorDeps, RunAccumulator } from '../../cli/src/orchestrator/run/types.ts';

import { captureFeatureCompletionSnapshot } from '../../cli/src/orchestrator/run/feature-scope.ts';
import { runEndGuardFindings } from '../../cli/src/orchestrator/run/run-end-guard-findings.ts';
import {
	findScenarioLosses,
	pushScenarioCatalogRestorations,
	scenarioCatalogRestoredMarker,
} from '../../cli/src/orchestrator/run/scenario-catalog-guard.ts';
import { testTempDir } from '../_helpers/temp.ts';

// An agent edits .aidd/testing-scenarios.md directly, so keeping existing scenarios is enforced
// after each iteration. These cases make the edits artifact runs made on 2026-11-28 (Steward
// #72805): drop a scenario, drop a named value, shorten one. A change listed with its old number
// and a reason under "Corrected or retired scenarios:" in the run's changelog entry stands.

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

async function project(): Promise<{ dir: string; store: FileAiddStore }> {
	const dir = await testTempDir('aidd-scenario-guard-');
	await mkdir(join(dir, '.aidd'), { recursive: true });
	await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), CATALOG);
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
	edit: {
		catalog: (text: string) => string;
		changelog?: string;
	},
) {
	const before = await captureFeatureCompletionSnapshot(store);
	await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), edit.catalog(CATALOG));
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

const dropTwo = (text: string): string => text.replace(/^2\. .*\n/m, '').replace(/^3\./m, '2.');

describe('scenario catalogue guard', () => {
	test('an omitted scenario puts the catalogue back and keeps the rejected one', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, { catalog: dropTwo });

		expect(live).toBe(CATALOG);
		expect(await archived(dir)).toEqual([dropTwo(CATALOG)]);
		const losses = acc.scenarioCatalogRestorations?.[0]?.losses ?? [];
		expect(losses.map((loss) => `${loss.number} ${loss.kind}`)).toContain('3 omitted');
		expect(acc.pendingCarryoverNotes.join('\n')).toContain('Corrected or retired scenarios:');
	});

	test('a scenario that lost a named value is narrowed and restored', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) =>
				text.replace('`demo export --format csv`', 'the CSV export and more'),
		});

		expect(live).toBe(CATALOG);
		expect(acc.scenarioCatalogRestorations?.[0]?.losses).toEqual([
			{ kind: 'narrowed', lostValues: ['demo export --format csv'], number: 2 },
		]);
	});

	test('a scenario that only got shorter is narrowed and restored', async () => {
		const { dir, store } = await project();
		const { acc, live } = await runGuard(dir, store, {
			catalog: (text) => text.replace(' and keeps the filter after a reload', ''),
		});

		expect(live).toBe(CATALOG);
		expect(acc.scenarioCatalogRestorations?.[0]?.losses).toEqual([
			{ kind: 'narrowed', lostValues: [], number: 3 },
		]);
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
		expect(acc.scenarioCatalogRestorations).toBeUndefined();
		expect(await archived(dir)).toEqual([]);
	});

	test('a source-backed correction listed in the changelog stands', async () => {
		const { dir, store } = await project();
		const corrected = (text: string): string =>
			text.replace(' and keeps the filter after a reload', '');
		const changelog =
			'Corrected or retired scenarios:\n- 3: dropped the filter clause, because the filter was removed';
		const { live } = await runGuard(dir, store, { catalog: corrected, changelog });

		expect(live).toBe(corrected(CATALOG));
	});

	test('an item with no reason does not count as documented', async () => {
		const { dir, store } = await project();
		const { live } = await runGuard(dir, store, {
			catalog: dropTwo,
			changelog: 'Corrected or retired scenarios:\n- 2: removed\n- 3: renumbered',
		});

		expect(live).toBe(CATALOG);
	});

	test('a list written in an earlier entry does not document this run', async () => {
		const dir = await testTempDir('aidd-scenario-guard-');
		await mkdir(join(dir, '.aidd'), { recursive: true });
		await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), CATALOG);
		await writeFile(
			join(dir, '.aidd', 'CHANGELOG.md'),
			'Corrected or retired scenarios:\n- 2: removed, because it was gone\n',
		);
		const store = new FileAiddStore(dir);
		const before = await captureFeatureCompletionSnapshot(store);
		await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), dropTwo(CATALOG));
		const acc = freshAcc();
		await pushScenarioCatalogRestorations(
			acc,
			{ store } as unknown as OrchestratorDeps,
			before.scenarioCatalog,
		);

		expect(await readFile(join(dir, '.aidd', 'testing-scenarios.md'), 'utf8')).toBe(CATALOG);
	});

	test('appended scenarios and an untouched catalogue are left alone', async () => {
		const { dir, store } = await project();
		const appended = (text: string): string =>
			text.replace('\n\n---', '\n4. Verify the new import refuses a file over 10 MB.\n\n---');
		const { acc, live } = await runGuard(dir, store, { catalog: appended });

		expect(live).toBe(appended(CATALOG));
		expect(acc.scenarioCatalogRestorations).toBeUndefined();
		expect(findScenarioLosses(CATALOG, CATALOG)).toEqual([]);
	});

	test('a deleted catalogue is put back', async () => {
		const { dir, store } = await project();
		const before = await captureFeatureCompletionSnapshot(store);
		await Bun.file(join(dir, '.aidd', 'testing-scenarios.md')).delete();
		await pushScenarioCatalogRestorations(
			freshAcc(),
			{ store } as unknown as OrchestratorDeps,
			before.scenarioCatalog,
		);

		expect(await readFile(join(dir, '.aidd', 'testing-scenarios.md'), 'utf8')).toBe(CATALOG);
	});

	test('a project with no catalogue is not given one', async () => {
		const dir = await testTempDir('aidd-scenario-guard-');
		await mkdir(join(dir, '.aidd'), { recursive: true });
		const store = new FileAiddStore(dir);
		const before = await captureFeatureCompletionSnapshot(store);
		await writeFile(join(dir, '.aidd', 'testing-scenarios.md'), CATALOG);
		await pushScenarioCatalogRestorations(
			freshAcc(),
			{ store } as unknown as OrchestratorDeps,
			before.scenarioCatalog,
		);

		expect(await readFile(join(dir, '.aidd', 'testing-scenarios.md'), 'utf8')).toBe(CATALOG);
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
