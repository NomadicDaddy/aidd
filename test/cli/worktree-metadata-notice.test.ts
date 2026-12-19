import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreeFinalization } from '../../cli/src/orchestrator/run/worktree-evidence.ts';

import { writeRunSummary } from '../../cli/src/orchestrator/run/artifacts.ts';
import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import { testTempDir } from '../_helpers/temp.ts';
import {
	FakeBackend,
	initializeGitProject,
	plan,
	rootDir,
} from './_helpers/orchestrator-fixture.ts';

// Where a discarded run's .aidd edits went is named in its end message: the ledger summary the
// run detail shows, and the AI summary the finish notice reads first. The AI summary is written
// before finalization, so the sentence is added to it afterwards.

interface Ended {
	ledger: Record<string, unknown>;
	notice: null | string;
}

async function endRun(finalization: WorktreeFinalization): Promise<Ended> {
	const projectDir = await testTempDir('aidd-metadata-notice-');
	await mkdir(join(projectDir, '.aidd', 'features'), { recursive: true });
	await writeFile(join(projectDir, 'base.ts'), 'export const base = 1;\n');
	await initializeGitProject(projectDir);
	const store = new FileAiddStore(projectDir);
	const acc = createRunAccumulator('run-notice', Date.now());
	acc.runTotals.iterations = 1;
	let notice: null | string = null;
	await writeRunSummary(
		{
			aiSummarizer: () => Promise.resolve('The run stopped blocked.'),
			backend: new FakeBackend([]),
			finalizeWorktree: () => Promise.resolve(finalization),
			observer: {
				onFinalSummary: (summary) => {
					notice = summary.aiSummary;
				},
			},
			rootDir,
			store,
		},
		plan(projectDir),
		acc,
		'exit_error',
		7,
		'run blocked',
	);
	const lines = (await readFile(join(projectDir, '.aidd', 'runs.jsonl'), 'utf8'))
		.trim()
		.split('\n');
	return { ledger: JSON.parse(lines.at(-1)!) as Record<string, unknown>, notice };
}

describe('a discarded run names where its .aidd edits are', () => {
	test('the kept copy, in the run detail and the finish notice', async () => {
		const dir = 'D:/p/.aidd/reports/evidence/runs/run-notice/metadata';
		const ended = await endRun({
			evidenceFiles: 0,
			keptMetadata: { changed: 2, deleted: 1, dir },
			mergeStatus: 'discarded',
		});

		const sentence = `Its .aidd edits were not written back; 2 changed file(s) and a list of 1 it deleted are kept at ${dir}.`;
		expect(ended.ledger.summary).toContain(sentence);
		expect(ended.ledger.aiSummary).toBe(`The run stopped blocked. ${sentence}`);
		expect(ended.notice).toBe(`The run stopped blocked. ${sentence}`);
	});

	test('the kept worktree, when the copy failed', async () => {
		const ended = await endRun({
			evidenceFiles: 0,
			mergeStatus: 'discarded',
			metadataKeepFailed: { dir: 'D:/wt/run-notice', reason: 'EACCES' },
		});

		const sentence =
			'Its .aidd edits could not be copied (EACCES), so its worktree was kept at D:/wt/run-notice.';
		expect(ended.ledger.summary).toContain(sentence);
		expect(ended.notice).toBe(`The run stopped blocked. ${sentence}`);
	});

	test('nothing is added when the run left no edits', async () => {
		const ended = await endRun({ evidenceFiles: 0, mergeStatus: 'discarded' });

		expect(ended.notice).toBe('The run stopped blocked.');
		expect(ended.ledger.summary).not.toContain('.aidd edits');
	});
});
