import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { testTempDir } from '../_helpers/temp.ts';

// A note that names an `aidd records` copy sends its reader there, and a project may have cleaned it
// up since. The citation forms are the ones existing notes use.

const COPY = 'reports/records/2026-12-07-fold-x';

async function projectWith(
	fields: Record<string, unknown>,
	manifest: Record<string, unknown> = { version: '1.0.0' },
): Promise<string> {
	const project = await testTempDir('aidd-note-copies-');
	const folder = join(project, '.aidd', 'features', 'notes-grid');
	await mkdir(folder, { recursive: true });
	await writeFile(join(project, 'package.json'), JSON.stringify(manifest));
	const record = { id: 'notes-grid', status: 'backlog', title: 'Grid', ...fields };
	await writeFile(join(folder, 'feature.json'), JSON.stringify(record));
	return project;
}

async function copyWarnings(project: string): Promise<string[]> {
	const result = await new FileAiddStore(project).validateFeatures();
	expect(result.valid).toBe(true);
	return (result.warnings ?? [])
		.filter((warning) => warning.message.startsWith('Notes name a copy'))
		.map((warning) => `${warning.id}: ${/at (\S+),/u.exec(warning.message)?.[1] ?? ''}`);
}

describe('notes that name a copy which is gone', () => {
	test.each([
		`the original is archived at .aidd/${COPY}.`,
		`archived at .aidd/${COPY}/ (sha256 abc).`,
		`(original kept in ${COPY}/).`,
		`see \`.aidd/${COPY}\`; then`,
		`.aidd\\reports\\records\\2026-12-07-fold-x`,
	])('are reported with the record and the path: %s', async (note) => {
		const found = [`notes-grid: .aidd/${COPY}`];
		expect(await copyWarnings(await projectWith({ notes: ['Built.', note] }))).toEqual(found);
		expect(await copyWarnings(await projectWith({ notes: note, status: 'deferred' }))).toEqual(
			found,
		);
	});

	test('older trims are reported too, each path once', async () => {
		const path = '.aidd/reports/consolidation/20261103-notes-trim/originals/a.feature.json';
		const notes = [`history archived at ${path} (sha256 abc).`, `again ${path}`];
		expect(await copyWarnings(await projectWith({ notes }))).toEqual([`notes-grid: ${path}`]);
	});

	test.each([
		['a note that says the copy is gone', `archived at .aidd/${COPY}, no longer on disk.`],
		['a note that says the folder is gone', `(archive .aidd/${COPY}/, a folder not on disk)`],
		['a placeholder', 'archived at .aidd/reports/records/<date>-fold-<id>/'],
		['a dated placeholder', 'archived at .aidd/reports/records/YYYY-MM-DD-fold-x'],
		['another project', `D:/other/.aidd/${COPY}`],
		['another reports folder', '.aidd/reports/shadow-review/gone.md'],
	])('stay quiet for %s', async (_case, note) => {
		expect(await copyWarnings(await projectWith({ notes: [note] }))).toEqual([]);
	});

	test('stay quiet while the copy is there, and no other field is read', async () => {
		const project = await projectWith({
			description: `see .aidd/reports/records/gone`,
			notes: [`archived at .aidd/${COPY}.`],
			spec: `1. Keep .aidd/reports/records/gone`,
		});
		await mkdir(join(project, '.aidd', COPY), { recursive: true });
		expect(await copyWarnings(project)).toEqual([]);
	});

	test("a derived app is not asked about the template's records, the template itself is", async () => {
		const fields = { notes: [`archived at .aidd/${COPY}.`], spernakit_version: '3.50.0' };
		const derived = { spernakit_version: '3.54.0', version: '1.0.0' };
		expect(await copyWarnings(await projectWith(fields, derived))).toEqual([]);
		expect(await copyWarnings(await projectWith(fields))).toHaveLength(1);
		const own = { notes: fields.notes };
		expect(await copyWarnings(await projectWith(own, derived))).toHaveLength(1);
	});
});
