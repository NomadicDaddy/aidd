import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { printJson } from '../../shared/src/metadata/json-format.ts';
import { planChange, planClose } from '../../shared/src/metadata/records/plan-change.ts';
import { planIntake } from '../../shared/src/metadata/records/plan-intake.ts';
import { planFold, planRemove } from '../../shared/src/metadata/records/plan-remove.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { RecordRefusal } from '../../shared/src/metadata/records/types.ts';
import { validatePlan } from '../../shared/src/metadata/records/validate.ts';
import { NOW, readRecordText, recordsProject } from '../_helpers/records-project.ts';

const FINDING = 'remediation-20261201-say-what-failed';

/** The lines of `after` that are not in `before`, and the reverse. */
function lineDiff(before: string, after: string): { added: string[]; removed: string[] } {
	const a = before.split('\n');
	const b = after.split('\n');
	return {
		added: b.filter((line) => !a.includes(line)),
		removed: a.filter((line) => !b.includes(line)),
	};
}

describe('aidd records: planning', () => {
	test('change keeps each layout and touches only the named field and updatedAt', async () => {
		const project = await recordsProject();
		const snapshot = await readProjectSnapshot(project);
		for (const id of ['notes-grid', 'pin-notes']) {
			const plan = planChange(snapshot, { feature: id, set: { title: 'Renamed' } }, NOW);
			expect(plan.changes.map((change) => change.path)).toEqual([
				`features/${id}/feature.json`,
			]);
			const diff = lineDiff(await readRecordText(project, id), plan.changes[0]?.after ?? '');
			expect(diff.removed.map((line) => line.trim().split('"')[1])).toEqual([
				'title',
				'updatedAt',
			]);
			expect(diff.added).toHaveLength(2);
		}
	});

	test('a note becomes the last entry and a lone string note becomes a list', async () => {
		const project = await recordsProject();
		const snapshot = await readProjectSnapshot(project);
		const plan = planChange(
			snapshot,
			{ feature: 'pin-notes', notes: ['2026-12-07: a note.'] },
			NOW,
		);
		const record = JSON.parse(plan.changes[0]?.after ?? '{}') as { notes: string[] };
		expect(record.notes).toEqual(['2026-12-07: a note.']);
	});

	test('a prettier record with its keys in their own order keeps that order', async () => {
		const project = await recordsProject();
		const path = join(project, '.aidd', 'features', 'pin-notes', 'feature.json');
		const value = {
			id: 'pin-notes',
			title: 'Pin notes',
			status: 'backlog',
			dependencies: ['notes-grid'],
		};
		const style = { indent: '\t', indentWidth: 4, keepKeyOrder: true, printWidth: 100 };
		await writeFile(path, printJson(value, style));
		const snapshot = await readProjectSnapshot(project);
		const plan = planChange(snapshot, { feature: 'pin-notes', set: { title: 'Pinned' } }, NOW);
		expect(plan.changes[0]?.after).toBe(
			printJson({ ...value, title: 'Pinned', updatedAt: NOW.toISOString() }, style),
		);
	});

	test('a hand-inlined object is refused with advice that fits it', async () => {
		const project = await recordsProject();
		const path = join(project, '.aidd', 'roadmap.json');
		await writeFile(
			path,
			'{\n\t"features": { "pin-notes": { "milestone": "v0.2" } },\n\t"milestones": {}\n}\n',
		);
		const snapshot = await readProjectSnapshot(project);
		expect(() =>
			planChange(snapshot, { feature: 'pin-notes', set: { title: 'x' } }, NOW),
		).toThrow(/kept on one line by hand/u);
	});

	test('a record that reprints differently is refused rather than reflowed', async () => {
		const project = await recordsProject();
		const path = join(project, '.aidd', 'features', 'pin-notes', 'feature.json');
		await writeFile(
			path,
			'{"id": "pin-notes",\n    "title": "Pin notes", "status": "backlog"}\n',
		);
		const snapshot = await readProjectSnapshot(project);
		expect(() =>
			planChange(snapshot, { feature: 'pin-notes', set: { title: 'x' } }, NOW),
		).toThrow(/cannot reproduce byte for byte/u);
	});

	test('change refuses a rename, an unknown record and a change that changes nothing', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		expect(() =>
			planChange(snapshot, { feature: 'pin-notes', set: { id: 'other' } }, NOW),
		).toThrow(RecordRefusal);
		expect(() => planChange(snapshot, { feature: 'missing', notes: ['x'] }, NOW)).toThrow(
			/no record/u,
		);
		const same = {
			feature: 'pin-notes',
			set: { title: 'Pin notes', updatedAt: '2026-12-01T10:00:00.000Z' },
		};
		expect(() => planChange(snapshot, same, NOW)).toThrow(/would not change/u);
	});

	test('intake writes the record and its mapping together, and parks beyond-MVP work', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const record = JSON.stringify({
			category: 'ui',
			dependencies: ['notes-grid'],
			description: 'Notes can be archived.',
			id: 'archive-notes',
			passes: false,
			spec: '1. Verify an archived note leaves the grid.',
			status: 'backlog',
			title: 'Archive notes',
		});
		const plan = await planIntake(snapshot, { milestone: 'v0.2', record }, NOW);
		expect(plan.changes.map((change) => change.path)).toEqual([
			'features/archive-notes/feature.json',
			'roadmap.json',
		]);
		const written = JSON.parse(plan.changes[0]?.after ?? '{}') as Record<string, unknown>;
		expect(written.status).toBe('waiting_approval');
		expect(written.priority).toBe(2);
		expect(written.createdAt).toBe(NOW.toISOString());
		const mapped = JSON.parse(plan.changes[1]?.after ?? '{}') as {
			features: Record<string, unknown>;
		};
		expect(mapped.features['archive-notes']).toEqual({
			dependencies: ['notes-grid'],
			milestone: 'v0.2',
		});
	});

	test('intake refuses a milestone the roadmap lacks and a record that exists', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const record = JSON.stringify({ id: 'pin-notes', status: 'backlog' });
		await expect(planIntake(snapshot, { milestone: 'v9.9', record }, NOW)).rejects.toThrow(
			/not in roadmap/u,
		);
		await expect(planIntake(snapshot, { milestone: 'v0.2', record }, NOW)).rejects.toThrow(
			/already exists/u,
		);
	});

	test('close is one call: completed, passing, shipped, stamped, noted, park context dropped', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const plan = planClose(
			snapshot,
			{ commit: 'e7d331e', feature: 'pin-notes', shippedVersion: '0.2.0' },
			NOW,
		);
		const record = JSON.parse(plan.changes[0]?.after ?? '{}') as Record<string, unknown>;
		expect(record).toMatchObject({
			passes: true,
			shippedVersion: '0.2.0',
			status: 'completed',
		});
		expect(record.completedAt).toBe(NOW.toISOString());
		expect((record.notes as string[]).at(-1)).toBe(
			'2026-12-07: completed in e7d331e, shipped in 0.2.0.',
		);
		expect(() =>
			planClose(snapshot, { commit: 'not-a-sha', feature: 'pin-notes' }, NOW),
		).toThrow(/not a commit hash/u);
	});

	test('close can say that nothing shipped, and a version and that statement never stand together', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const options = { commit: 'e7d331e', feature: 'pin-notes', shipsNothing: 'only tests' };
		const record = JSON.parse(
			planClose(snapshot, options, NOW).changes[0]?.after ?? '{}',
		) as Record<string, unknown>;
		expect(record).toMatchObject({ shipsNothing: 'only tests', status: 'completed' });
		expect(record.shippedVersion).toBeUndefined();
		expect((record.notes as string[]).at(-1)).toBe(
			'2026-12-07: completed in e7d331e, shipped nothing (only tests).',
		);
		expect(() => planClose(snapshot, { ...options, shippedVersion: '0.2.0' }, NOW)).toThrow(
			/either shippedVersion or shipsNothing/u,
		);
		expect(() => planClose(snapshot, { ...options, shipsNothing: ' ' }, NOW)).toThrow(
			/must say in a few words/u,
		);
		expect(() =>
			planChange(
				snapshot,
				{ feature: 'pin-notes', set: { shipsNothing: 'only tests' } },
				NOW,
			),
		).toThrow(/only a completed record/u);
	});

	test('remove drops the folder and the mapping; fold refuses an open finding', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const removal = await planRemove(snapshot, 'pin-notes');
		expect(removal.changes.map((change) => [change.path, change.after])).toEqual([
			['features/pin-notes/feature.json', null],
			['roadmap.json', expect.any(String)],
		]);
		const fold = { finding: 'pin-notes', spec: '1. x', target: 'notes-grid' };
		await expect(planFold(snapshot, fold, NOW)).rejects.toThrow(/not-completed/u);
	});

	test('fold gives the target the merged spec, a dated note and both files lists', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const spec =
			'1. Verify the grid lists every note.\n2. Verify a note opens in the editor.\n3. Verify a failed save names the note.';
		const plan = await planFold(
			snapshot,
			{ finding: FINDING, spec, target: 'notes-grid' },
			NOW,
		);
		expect(plan.changes.map((change) => change.path)).toEqual([
			'features/notes-grid/feature.json',
			`features/${FINDING}/feature.json`,
			'roadmap.json',
		]);
		const target = JSON.parse(plan.changes[0]?.after ?? '{}') as Record<string, unknown>;
		expect(target.spec).toBe(spec);
		expect(target.affectedFiles).toEqual(['src/feedback.ts', 'src/grid.ts']);
		const note = (target.notes as string[]).at(-1);
		expect(note).toContain(`folded ${FINDING} (sha256 `);
		expect(note).toContain('findings-ledger.jsonl');
		// The copy is temporary, so the note must not send a reader to it.
		expect(note).not.toContain('reports/records');
	});

	test('validation refuses only what the operation newly breaks', async () => {
		const project = await recordsProject();
		const snapshot = await readProjectSnapshot(project);
		// A dependency on a record that does not exist is a contract issue the store reports.
		const broken = planChange(
			snapshot,
			{ feature: 'pin-notes', set: { dependencies: ['nowhere'] } },
			NOW,
		);
		expect((await validatePlan(snapshot, broken.changes)).introduced.length).toBeGreaterThan(0);
		// Once the project already has that issue, an unrelated change still passes.
		await writeFile(
			join(project, '.aidd', 'features', 'pin-notes', 'feature.json'),
			broken.changes[0]?.after ?? '',
		);
		const later = await readProjectSnapshot(project);
		const unrelated = planChange(
			later,
			{ feature: 'notes-grid', notes: ['2026-12-07: x.'] },
			NOW,
		);
		expect((await validatePlan(later, unrelated.changes)).introduced).toEqual([]);
	});

	test('a removal that leaves another record pointing at it is refused by validation', async () => {
		const snapshot = await readProjectSnapshot(await recordsProject());
		const plan = await planRemove(snapshot, 'notes-grid');
		expect((await validatePlan(snapshot, plan.changes)).introduced.length).toBeGreaterThan(0);
	});
});
