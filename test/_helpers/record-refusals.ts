import { serializeRoadmap } from 'aidd-shared/metadata/roadmap';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// One project with a record for every reason a launch refuses one, shared by the tests that hold
// the shared rule, the launch routes, the recipe launch and the CLI against the same cases. Every
// record's id differs from its directory, so each can be named both ways.

interface SeedRecord {
	[field: string]: unknown;
	milestone?: string;
}

const records: Record<string, SeedRecord> = {
	buildable: {},
	dangling: { dependencies: ['never-written'] },
	// Deferred beyond the first milestone: its owner's decision is the reason, not the milestone.
	deferred: { milestone: 'v2.0', status: 'deferred' },
	finding: { auditSource: 'SECURITY', category: 'Audit' },
	finished: { passes: true, status: 'completed' },
	incoherent: { passes: true, status: 'in_progress' },
	// Parked as well, as a record planned beyond the first milestone is until its turn comes.
	later: { milestone: 'v2.0', status: 'waiting_approval' },
	parked: {
		blockingContext: {
			commands: [],
			outputExcerpt: '',
			parkedAt: '2026-12-01T00:00:00.000Z',
			reason: 'The key is missing.',
			waitsOn: 'the signing key.',
		},
		status: 'waiting_approval',
	},
	'two-open': { dependencies: ['buildable', 'id-parked'] },
};

/** Every refused record of the seeded project, with the sentence that refuses it. */
export const refusalCases = [
	{
		directory: 'missing',
		kind: 'unknown',
		sentence:
			"Record 'missing' doesn't exist: no readable record in .aidd/features has that id or directory.",
	},
	{
		directory: 'finished',
		kind: 'finished',
		sentence: "Record 'finished' is already completed.",
	},
	{
		directory: 'incoherent',
		kind: 'finished',
		sentence:
			"Record 'incoherent' is marked as passing while its status is 'in_progress', so no run builds it.",
	},
	{
		directory: 'parked',
		kind: 'parked',
		sentence:
			"Record 'parked' is parked with status 'waiting_approval' and waits for: the signing key.",
	},
	{
		directory: 'deferred',
		kind: 'parked',
		sentence:
			"Record 'deferred' is parked with status 'deferred' and waits for: its owner to take it up again.",
	},
	{
		directory: 'dangling',
		kind: 'waiting',
		sentence: "Record 'dangling' waits for another record: 'never-written' (doesn't exist).",
	},
	{
		directory: 'two-open',
		kind: 'waiting',
		sentence:
			"Record 'two-open' waits for 2 other records: 'buildable' (backlog), 'id-parked' (waiting_approval).",
	},
	{
		directory: 'later',
		kind: 'outside-milestone',
		sentence:
			"Roadmap gate blocked coding: later is in milestone 'v2.0', outside active milestone 'v1.0'",
	},
] as const;

/** Every refusal, by the record's directory and, where the record exists, by its id. */
export const namedRefusals = refusalCases.flatMap(({ directory, sentence }) => [
	{ name: directory, sentence },
	...(directory === 'missing' ? [] : [{ name: `id-${directory}`, sentence }]),
]);

/** The records of the seeded project that a coding run can build. */
export const buildableRecords = ['buildable', 'finding'];

/**
 * Writes the project's `.aidd` with its records and roadmap.
 * @param projectDir The project.
 */
export async function seedRefusalProject(projectDir: string): Promise<void> {
	const metadataDir = join(projectDir, '.aidd');
	for (const [directory, { milestone: _, ...fields }] of Object.entries(records)) {
		await writeRecord(projectDir, directory, fields);
	}
	await writeFile(join(metadataDir, 'spec.md'), '# Sample\n');
	const roadmap = {
		features: Object.fromEntries(
			Object.entries(records).map(([directory, { milestone }]) => [
				directory,
				{ milestone: milestone ?? 'v1.0' },
			]),
		),
		milestones: { 'v1.0': { priority: 1 }, 'v2.0': { priority: 2 } },
	};
	await writeFile(join(metadataDir, 'roadmap.json'), serializeRoadmap(roadmap));
}

/**
 * Writes one record over whatever its directory holds.
 * @param projectDir The project.
 * @param directory The record's directory; its id is `id-<directory>`.
 * @param fields What differs from an open backlog record.
 */
export async function writeRecord(
	projectDir: string,
	directory: string,
	fields: Record<string, unknown> = {},
): Promise<void> {
	const dir = join(projectDir, '.aidd', 'features', directory);
	await mkdir(dir, { recursive: true });
	const record = { id: `id-${directory}`, passes: false, priority: 1, status: 'backlog' };
	await writeFile(
		join(dir, 'feature.json'),
		`${JSON.stringify({ ...record, title: directory, ...fields }, null, '\t')}\n`,
	);
}

/**
 * Hashes every path and byte below a folder.
 * @param dir The folder.
 * @returns The hash, equal only when nothing was added, removed or changed.
 */
export async function treeHash(dir: string): Promise<string> {
	const hash = createHash('sha256');
	const walk = async (current: string): Promise<void> => {
		const entries = await readdir(current, { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			const full = join(current, entry.name);
			hash.update(full);
			if (entry.isDirectory()) await walk(full);
			else hash.update(await readFile(full));
		}
	};
	await walk(dir);
	return hash.digest('hex');
}
