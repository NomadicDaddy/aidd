import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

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
	// The newest version heading. A leading `## [Unreleased]` holds changes no cut has stamped yet
	// (fleet versioning rule, #38767): it is not a version, so it is passed over. Anywhere else it
	// is out of order, and parity refuses it on its own (Roger #38866).
	const matches = [...changelogText.matchAll(/^## \[([^\]]+)\]/gmu)];
	const leadingUnreleased = matches[0]?.[1] === 'Unreleased';
	const versionMatches = leadingUnreleased ? matches.slice(1) : matches;
	if (versionMatches.some((match) => match[1] === 'Unreleased')) {
		throw new Error('docs/CHANGELOG.md: [Unreleased] must be the first section, if present');
	}
	const newest = versionMatches[0];
	const changelogVersion = newest?.[1];
	if (newest === undefined || changelogVersion === undefined) {
		throw new Error('docs/CHANGELOG.md must start with a version heading');
	}
	// The newest heading's own line-start offset, so a mention of its text inside [Unreleased] (or
	// anywhere above it) can't start the notes early (Roger #75706).
	const start = newest.index;
	return {
		changelogEntry:
			sinceVersion === undefined
				? extractChangelogEntry(changelogText, start)
				: extractChangelogRange(changelogText, start, changelogVersion, sinceVersion),
		changelogText,
		changelogVersion,
		packageVersion: packageJson.version,
		versionFile,
	};
}

export function assertVersionParity(info: VersionInfo): string[] {
	const issues: string[] = [];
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

// The newest version's section, from its heading (at `start`, a line start) to the next heading.
function extractChangelogEntry(changelogText: string, start: number): string {
	const next = changelogText.indexOf('\n## [', start + 1);
	return changelogText.slice(start, next < 0 ? undefined : next).trim();
}

// Every section from the newest version's heading (at `start`) down to the previous release's
// heading. The previous release must have a heading below the newest one: a since-version the
// changelog doesn't name, or the newest version itself, is refused rather than rendering an empty or
// partial range. The end is searched as a line start too (`\n## [`), so a mention can't end it early.
function extractChangelogRange(
	changelogText: string,
	start: number,
	version: string,
	since: string,
): string {
	if (since === version) {
		throw new Error(
			`--since ${since} is the version being released; name the release before it`,
		);
	}
	const end = changelogText.indexOf(`\n## [${since}]`, start);
	if (end < 0) {
		throw new Error(`docs/CHANGELOG.md has no [${since}] heading below [${version}]`);
	}
	return changelogText.slice(start, end).trim();
}
