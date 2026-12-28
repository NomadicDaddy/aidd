import { fromMarkdown } from 'mdast-util-from-markdown';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type VersionHeading, versionHeadings } from './headings.ts';
import { changelogBodyEnd, notesBetween } from './notes-range.ts';

export interface PackageJsonShape {
	version?: unknown;
}

export interface VersionInfo {
	changelogEntry: string;
	// The whole changelog as read, so a check of the notes reads the same snapshot they are cut from.
	changelogText: string;
	changelogVersion: string;
	packageVersion: string;
	versionFile: string;
}

// LICENSE, THIRD-PARTY-LICENSES.md and licenses/ are not optional extras: they are what tells a
// recipient of the source tree what they received and under which terms. Do not drop them from
// this list.
export const PUBLIC_DOCUMENT_FILE_ASSETS = [
	'README.md',
	'CONTRIBUTING.md',
	'CODE_OF_CONDUCT.md',
	'SECURITY.md',
	'SUPPORT.md',
	'PRIVACY.md',
	'LICENSE',
	'THIRD-PARTY-LICENSES.md',
	'THIRD-PARTY-NOTICES.md',
] as const;

export const PUBLIC_DOCUMENT_ROOT_ASSETS = ['licenses', 'docs'] as const;

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Reads the release version metadata. With `sinceVersion` (the last published release, without
 * its `v`), `changelogEntry` holds every section from the newest version down to, not including,
 * that release's own heading, so a release's notes cover everything shipped since the one before
 * it rather than only its last patch.
 */
export async function readVersionInfo(
	rootDir: string,
	sinceVersion?: string,
): Promise<VersionInfo> {
	const versionFile = (await readFile(join(rootDir, 'VERSION'), 'utf8')).trim();
	const packageText = await readFile(join(rootDir, 'package.json'), 'utf8');
	const packageJson = JSON.parse(packageText) as PackageJsonShape;
	if (typeof packageJson.version !== 'string') {
		throw new Error('package.json version must be a string');
	}
	const changelogText = await readFile(join(rootDir, 'docs', 'CHANGELOG.md'), 'utf8');
	// The version headings as Markdown parses them, so neither a mention of a heading's text inside
	// [Unreleased] (Roger #75706) nor a heading-shaped line in a code block (Roger #100038) is a
	// boundary. A leading `## [Unreleased]` holds changes no cut has stamped yet (fleet versioning
	// rule, #38767): it is not a version, so it is passed over. Anywhere else it is out of order,
	// and parity refuses it on its own (Roger #38866).
	const tree = fromMarkdown(changelogText);
	const headings = versionHeadings(tree);
	const versions = headings[0]?.label === 'Unreleased' ? headings.slice(1) : headings;
	if (versions.some((heading) => heading.label === 'Unreleased')) {
		throw new Error('docs/CHANGELOG.md: [Unreleased] must be the first section, if present');
	}
	const newest = versions[0];
	if (newest === undefined) {
		throw new Error('docs/CHANGELOG.md must start with a version heading');
	}
	return {
		changelogEntry: notesBetween(
			tree,
			changelogText,
			newest.offset,
			sinceVersion === undefined
				? (versions[1]?.offset ?? changelogBodyEnd(tree, changelogText))
				: sinceRangeEnd(versions, sinceVersion),
			headings,
		),
		changelogText,
		changelogVersion: newest.label,
		packageVersion: packageJson.version,
		versionFile,
	};
}

/**
 * Compares the places that name the release's version.
 * @param info The version metadata as read from the tree.
 * @param expectedTag The tag about to be published, with its `v`; left out for a local check.
 * @returns One line per disagreement; empty when all agree.
 */
export function assertVersionParity(info: VersionInfo, expectedTag?: string): string[] {
	const issues: string[] = [];
	if (expectedTag !== undefined && expectedTag !== `v${info.packageVersion}`) {
		issues.push(
			`the tag (${expectedTag}) does not match package.json (v${info.packageVersion})`,
		);
	}
	if (info.versionFile !== info.packageVersion) {
		issues.push(
			`VERSION (${info.versionFile}) does not match package.json (${info.packageVersion})`,
		);
	}
	if (info.changelogVersion !== info.packageVersion) {
		issues.push(
			`docs/CHANGELOG.md latest version (${info.changelogVersion}) does not match package.json (${info.packageVersion})`,
		);
	}
	return issues;
}

export function formatReleaseNotes(info: VersionInfo): string {
	return [`# aidd v${info.packageVersion}`, '', info.changelogEntry.trim(), ''].join('\n');
}

// Where the notes from the newest version's heading (`versions[0]`) end: the previous release's
// parsed heading. The previous release must have a heading below the newest one: a since-version
// the changelog doesn't name, or the newest version itself, is refused rather than rendering an
// empty or partial range.
function sinceRangeEnd(versions: VersionHeading[], since: string): number {
	const [newest] = versions;
	if (newest === undefined)
		throw new Error('docs/CHANGELOG.md must start with a version heading');
	if (since === newest.label) {
		throw new Error(
			`--since ${since} is the version being released; name the release before it`,
		);
	}
	const end = versions.find((heading, index) => index > 0 && heading.label === since);
	if (end === undefined) {
		throw new Error(`docs/CHANGELOG.md has no [${since}] heading below [${newest.label}]`);
	}
	return end.offset;
}
