import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseArgs } from 'aidd-shared/args/index';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/exit-codes';

import { run } from '../../cli/src/app.ts';
import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { settleNamedRecord } from '../../cli/src/preflight-record.ts';
import {
	namedRefusals,
	refusalCases,
	seedRefusalProject,
	treeHash,
	writeRecord,
} from '../_helpers/record-refusals.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { config, FakeBackend, rootDir } from './_helpers/orchestrator-fixture.ts';

let projectDir = '';
let store: FileAiddStore;
beforeEach(async () => {
	projectDir = await testTempDir('aidd-named-record-');
	await seedRefusalProject(projectDir);
	store = new FileAiddStore(projectDir);
});

const log = spyOn(console, 'log');
afterEach(() => {
	log.mockReset();
});

function plan(...args: string[]) {
	return resolveRunPlan(
		parseArgs(['--project-dir', projectDir, '--cli', 'native', ...args]),
		config,
	);
}

// Coding is the mode of a run without a mode flag.
describe('aidd --feature <id>', () => {
	test('prints why the record can’t be built, exits as a run without work, and writes nothing', async () => {
		log.mockImplementation(() => {});
		const before = await treeHash(projectDir);
		for (const { name, sentence } of namedRefusals) {
			const args = ['--project-dir', projectDir, '--cli', 'native', '--ignore-rest'];
			const code = await run([...args, '--feature', name]);
			expect({ code, name }).toEqual({ code: orchestratorExitCodes.success, name });
			expect(log.mock.calls.at(-1)).toEqual([sentence]);
		}
		expect(await treeHash(projectDir)).toBe(before);
	});
});

describe('settling the record a run names', () => {
	test('a record named by its id is selected, prompted and leased by its directory', async () => {
		const byId = plan('--feature', 'id-buildable');
		expect(await settleNamedRecord(byId, store, false)).toBeUndefined();
		expect(byId.scope.feature).toBe('buildable');
		expect(byId.prompt.variables.feature).toBe('buildable');
		const filtered = plan('--filter-by', 'id', '--filter', 'buildable');
		expect(await settleNamedRecord(filtered, store, false)).toBeUndefined();
		expect(filtered.scope.filters).toEqual([{ field: 'id', value: 'id-buildable' }]);
	});

	test('a run that names no record, or won’t select one, is left alone', async () => {
		for (const args of [
			[],
			['--filter-by', 'id', '--filter', 'finished*'],
			['--feature', 'finished', '--validate'],
			['--feature', 'finished', '--prompt', 'Look around.'],
			['--feature', 'finished', '--audit', 'SECURITY'],
		])
			expect(await settleNamedRecord(plan(...args), store, false)).toBeUndefined();
	});
});

describe('a record blocked between the launch and the start', () => {
	async function runManaged(name: string) {
		const managed = plan('--feature', name);
		expect(await settleNamedRecord(managed, store, true)).toBeUndefined();
		const backend = new FakeBackend([{ reason: 'provider', type: 'error' }]);
		const code = await runOrchestrator(managed, { backend, rootDir, store });
		const runs = (await readFile(join(store.metadataDir, 'runs.jsonl'), 'utf8')).trim();
		const summary = JSON.parse(runs.split('\n').at(-1) ?? '') as { summary: string };
		return { calls: backend.calls, code, summary: summary.summary };
	}

	test('ends a panel run without a model call, with the sentence as its summary', async () => {
		await writeRecord(projectDir, 'buildable', { passes: true, status: 'completed' });
		expect(await runManaged('id-buildable')).toEqual({
			calls: 0,
			code: orchestratorExitCodes.success,
			summary: "Record 'buildable' is already completed.",
		});
	});

	for (const { directory, sentence } of refusalCases) {
		test(`does so when it is ${directory}`, async () => {
			const { calls, summary } = await runManaged(directory);
			expect({ calls, summary }).toEqual({ calls: 0, summary: sentence });
		});
	}

	test('does so when the roadmap became unreadable', async () => {
		await writeFile(join(projectDir, '.aidd', 'roadmap.json'), '{ not json');
		const { calls, summary } = await runManaged('buildable');
		expect(calls).toBe(0);
		expect(summary).toStartWith('Roadmap gate blocked coding: roadmap.json is invalid');
	});
});
