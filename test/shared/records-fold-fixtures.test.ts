import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { assessFoldSource } from '../../shared/src/metadata/records/eligibility.ts';
import { executePlan } from '../../shared/src/metadata/records/execute.ts';
import { expectedFlags } from '../../shared/src/metadata/records/guards.ts';
import { planFold } from '../../shared/src/metadata/records/plan-remove.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { RecordRefusal } from '../../shared/src/metadata/records/types.ts';
import { assessFoldSource as skillAssess } from '../../skills/consolidate-features/scripts/check-fold-eligibility.ts';
import { NOW, projectState, recordsProject } from '../_helpers/records-project.ts';

// One fixture set for both fold gates (record-changes-through-one-aidd-command criterion 10): the
// consolidate-features helper staged into projects, and the records command. Each case is judged by
// both, and the command's own fold is run against the same state.

const FINDING = 'remediation-20261201-say-what-failed';
const FINDING_FILE = `features/${FINDING}/feature.json`;
const ARCHIVE = 'reports/records/2026-12-07-fold-x';
const FOLD = {
	finding: FINDING,
	spec: '1. Verify the grid lists every note.\n2. Verify a note opens in the editor.\n3. Verify a failed save names the note.',
	target: 'notes-grid',
};

async function rewriteFinding(
	project: string,
	edit: (record: Record<string, unknown>) => void,
): Promise<void> {
	const path = join(project, '.aidd', FINDING_FILE);
	const record = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
	edit(record);
	await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
}

describe('fold eligibility: one fixture set for the skill helper and the command', () => {
	test('a completed, passing, unchanged finding is eligible to both and folds', async () => {
		const project = await recordsProject();
		const bytes = await readFile(join(project, '.aidd', FINDING_FILE));
		expect(skillAssess(bytes).reason).toBe('eligible');
		expect(assessFoldSource(bytes).reason).toBe('eligible');
		const snapshot = await readProjectSnapshot(project);
		const plan = await planFold(snapshot, FOLD, NOW);
		const expect_ = new Map(
			expectedFlags(plan.changes).map(
				(flag) => flag.replace('--expect ', '').split('=') as [string, string],
			),
		);
		await executePlan(snapshot, plan, {
			apply: true,
			archive: ARCHIVE,
			expect: expect_,
		});
		expect((await projectState(project)).has(FINDING_FILE)).toBe(false);
	});

	test('an open finding is refused by both', async () => {
		const project = await recordsProject();
		await rewriteFinding(project, (record) => {
			record.status = 'backlog';
			record.passes = false;
		});
		const bytes = await readFile(join(project, '.aidd', FINDING_FILE));
		expect(skillAssess(bytes).reason).toBe('not-completed');
		expect(assessFoldSource(bytes).reason).toBe('not-completed');
		await expect(planFold(await readProjectSnapshot(project), FOLD, NOW)).rejects.toThrow(
			/not-completed/u,
		);
	});

	test('a reopened finding, completed but no longer passing, is refused by both', async () => {
		const project = await recordsProject();
		await rewriteFinding(project, (record) => {
			record.passes = false;
		});
		const bytes = await readFile(join(project, '.aidd', FINDING_FILE));
		expect(skillAssess(bytes).reason).toBe('not-passing');
		expect(assessFoldSource(bytes).reason).toBe('not-passing');
		await expect(planFold(await readProjectSnapshot(project), FOLD, NOW)).rejects.toThrow(
			/not-passing/u,
		);
	});

	test('a finding edited after it was read is refused by both', async () => {
		const project = await recordsProject();
		const read = await readFile(join(project, '.aidd', FINDING_FILE));
		const snapshotSha = assessFoldSource(read).sha256;
		const snapshot = await readProjectSnapshot(project);
		const plan = await planFold(snapshot, FOLD, NOW);
		const expect_ = new Map(
			expectedFlags(plan.changes).map(
				(flag) => flag.replace('--expect ', '').split('=') as [string, string],
			),
		);
		await rewriteFinding(project, (record) => {
			record.notes = ['an owner edit made after the fold was planned'];
		});
		const edited = await readFile(join(project, '.aidd', FINDING_FILE));
		expect(skillAssess(edited, snapshotSha).reason).toBe('source-changed');
		expect(assessFoldSource(edited, snapshotSha).reason).toBe('source-changed');
		const before = await projectState(project);
		await expect(
			executePlan(snapshot, plan, { apply: true, archive: ARCHIVE, expect: expect_ }),
		).rejects.toThrow(RecordRefusal);
		expect(await projectState(project)).toEqual(before);
	});
});
