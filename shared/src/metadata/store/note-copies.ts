import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature, FeatureValidationIssue } from '../features/types.ts';

import { metadataPath } from '../paths.ts';

// `aidd records` copies each file it touches under .aidd/reports/records/ so a failed apply can be
// undone, and older notes trims kept theirs under .aidd/reports/consolidation/. A project may clean
// up its reports, so a note that still names such a copy can send a reader to a folder that is gone.
// A path that starts anywhere but at `.aidd/` or `reports/` belongs to another project and isn't
// judged.
const COPY_PATH =
	/(?<![\w./\\-])(?:\.aidd[\\/])?(reports[\\/](?:records|consolidation)[\\/][^\s"'`()[\]]+)/gu;
const TRAILING = /[.,;:/\\]+$/u;
const PLACEHOLDER = /[<>{}*]|YYYY/u;
const SAYS_GONE = /\b(?:no longer|not) on disk\b/iu;

function noteEntries(notes: unknown): string[] {
	const entries: unknown[] = Array.isArray(notes) ? notes : [notes];
	return entries.filter((entry): entry is string => typeof entry === 'string');
}

/** The copies a record's notes name, from `.aidd`, except in a note that says its copy is gone. */
function citedCopies(notes: unknown): string[] {
	const paths = noteEntries(notes)
		.filter((entry) => !SAYS_GONE.test(entry))
		.flatMap((entry) => [...entry.matchAll(COPY_PATH)])
		.map((match) => match[1]!.replaceAll('\\', '/').replace(TRAILING, ''))
		.filter((path) => !PLACEHOLDER.test(path));
	return [...new Set(paths)];
}

/** Whether the project was built from the Spernakit template, whose own records it can't edit. */
async function isDerivedApp(projectDir: string): Promise<boolean> {
	try {
		const manifest: unknown = JSON.parse(
			await readFile(join(projectDir, 'package.json'), 'utf8'),
		);
		return typeof manifest === 'object' && manifest !== null && 'spernakit_version' in manifest;
	} catch {
		return false;
	}
}

function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

/**
 * A warning for each copy a record's notes name that is not on disk. In a derived app the template's
 * own records are left out: their notes name copies in the template's repository, and only it can
 * correct them.
 * @param projectDir The project root.
 * @param features Every loaded feature.
 * @returns The warnings, one per record and path.
 */
export async function missingCopyWarnings(
	projectDir: string,
	features: Feature[],
): Promise<FeatureValidationIssue[]> {
	const derived = await isDerivedApp(projectDir);
	const cited = features
		.filter((feature) => !(derived && 'spernakit_version' in feature))
		.flatMap((feature) =>
			citedCopies(feature['notes']).map((path) => ({
				id: feature.directory ?? feature.id,
				path,
			})),
		);
	const found = await Promise.all(
		cited.map(({ path }) => exists(join(metadataPath(projectDir), path))),
	);
	return cited
		.filter((_entry, index) => !found[index])
		.map(({ id, path }) => ({
			id,
			message: `Notes name a copy at .aidd/${path}, which is not on disk: say there that it is no longer on disk, or name where it is kept`,
		}));
}
