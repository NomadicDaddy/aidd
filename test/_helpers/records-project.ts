import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { printJson } from '../../shared/src/metadata/json-format.ts';
import { testTempDir } from './temp.ts';

// A synthetic project for `aidd records` in the two layouts real corpora hold: prettier's
// canonical form (tabs, sorted keys, short arrays inline, as `prettier --write` with the sort
// plugin leaves a record) and the plain `JSON.stringify(_, null, 2)` a fresh project's store
// writes. The content is invented; no real project's records are copied.

export const STAMP = '2026-12-01T10:00:00.000Z';
export const NOW = new Date('2026-12-07T12:00:00.000Z');

export function sha(text: Buffer | string): string {
	return createHash('sha256').update(text).digest('hex');
}

const durable = {
	category: 'ui',
	createdAt: STAMP,
	dependencies: [],
	description: 'Notes open in a grid and an editor.',
	id: 'notes-grid',
	notes: ['2026-12-01: first build.'],
	passes: true,
	priority: 1,
	spec: '1. Verify the grid lists every note.\n2. Verify a note opens in the editor.',
	status: 'completed',
	title: 'Notes grid',
	updatedAt: STAMP,
	affectedFiles: ['src/grid.ts'],
	completedAt: STAMP,
};

const finding = {
	affectedFiles: ['src/grid.ts', 'src/feedback.ts'],
	category: 'ui',
	completedAt: STAMP,
	createdAt: STAMP,
	dependencies: ['notes-grid'],
	description: 'A failed save says what failed.',
	id: 'remediation-20261201-say-what-failed',
	notes: ['2026-12-01: filed.'],
	passes: true,
	priority: 2,
	spec: '1. Verify a failed save names the note.',
	status: 'completed',
	title: 'Say what failed',
	updatedAt: STAMP,
};

const open = {
	category: 'ui',
	createdAt: STAMP,
	dependencies: ['notes-grid'],
	description: 'Notes can be pinned.',
	id: 'pin-notes',
	passes: false,
	priority: 3,
	spec: '1. Verify a pinned note sorts first.',
	status: 'backlog',
	title: 'Pin notes',
	updatedAt: STAMP,
};

const roadmap = {
	features: {
		'notes-grid': { dependencies: [], milestone: 'MVP' },
		'pin-notes': { dependencies: ['notes-grid'], milestone: 'v0.2' },
		'remediation-20261201-say-what-failed': { dependencies: ['notes-grid'], milestone: 'MVP' },
	},
	milestones: {
		MVP: { description: 'First slice.', priority: 1 },
		'v0.2': { description: 'Second slice.', priority: 2 },
	},
};

/** The records the fixture writes, by folder, with the layout each is written in. */
export const FIXTURE_RECORDS = {
	'notes-grid': { layout: 'prettier', value: durable },
	'pin-notes': { layout: 'stringify', value: open },
	'remediation-20261201-say-what-failed': { layout: 'prettier', value: finding },
} as const;

async function writeRecord(metadataDir: string, id: string, text: string): Promise<void> {
	await mkdir(join(metadataDir, 'features', id), { recursive: true });
	await writeFile(join(metadataDir, 'features', id, 'feature.json'), text);
}

/** A temp project with three records and a roadmap; returns its directory. */
export async function recordsProject(): Promise<string> {
	const projectDir = await testTempDir('aidd-records-');
	const metadataDir = join(projectDir, '.aidd');
	await mkdir(metadataDir, { recursive: true });
	await writeFile(join(metadataDir, 'roadmap.json'), printJson(roadmap));
	for (const [id, record] of Object.entries(FIXTURE_RECORDS)) {
		const text =
			record.layout === 'prettier'
				? printJson(record.value)
				: `${JSON.stringify(record.value, null, 2)}\n`;
		await writeRecord(metadataDir, id, text);
	}
	return projectDir;
}

/** Every file under `.aidd` (lease folder aside) with its sha256: the project's whole state. */
export async function projectState(projectDir: string): Promise<Map<string, string>> {
	const root = join(projectDir, '.aidd');
	const state = new Map<string, string>();
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name)
			.slice(root.length + 1)
			.replaceAll('\\', '/');
		if (path.startsWith('checkout-lease/')) continue;
		state.set(path, sha(await readFile(join(root, path))));
	}
	return state;
}

/** A record's text as it is on disk now. */
export function readRecordText(projectDir: string, id: string): Promise<string> {
	return readFile(join(projectDir, '.aidd', 'features', id, 'feature.json'), 'utf8');
}
