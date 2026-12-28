/**
 * Release version parity and release-notes rendering.
 *
 * Enforces: VERSION, the root package.json version, and the top `## [x.y.z]` heading in
 * docs/CHANGELOG.md all name the same version before a tag is cut. No assertion ID: the catalog
 * states no invariant over release metadata.
 *
 * `--check` validates parity only. Without it the script also writes the release notes the
 * Release workflow attaches to the GitHub release. aidd ships as source, so this is the whole of
 * release packaging: GitHub generates the source archives from the tag itself.
 *
 * Before writing, the whole changelog is checked for bare @mentions, which GitHub would render as
 * mentions of real accounts; any refuses the notes (exit 1).
 *
 * `--since <version>` names the last published release (the Release workflow passes the tag
 * `releases/latest` resolves to, with or without its `v`). The notes then hold every changelog
 * section above that release's heading, not only the newest one.
 *
 * `--tag <tag>` names the tag being published. It has to be `v` plus the package version, or
 * nothing is written (exit 1).
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { cwd, exit } from 'node:process';
import { parseArgs } from 'node:util';

import {
	assertVersionParity,
	errorMessage,
	formatReleaseNotes,
	readVersionInfo,
} from './lib/release/common.ts';
import { findBareMentions } from './lib/release/mentions.ts';

const OUTPUT_DIR = 'dist/release';
const OUTPUT_FILE = 'release-notes.md';

export async function runReleaseNotes(
	rootDir = cwd(),
	checkOnly = false,
	sinceTag?: string,
	tag?: string,
): Promise<number> {
	// The workflow passes a tag such as `v3.7.0`; the changelog heading is `## [3.7.0]`.
	const sinceVersion = sinceTag?.replace(/^v/u, '');
	try {
		// --check is parity only, so a floor matters only when rendering: `--check --since <any>`
		// passes or fails exactly as `--check` does (Roger #75689).
		const info = await readVersionInfo(rootDir, checkOnly ? undefined : sinceVersion);
		const issues = assertVersionParity(info, tag);
		if (issues.length > 0) {
			console.error('[FAIL] release version parity:');
			for (const issue of issues) console.error(`- ${issue}`);
			return 1;
		}
		if (checkOnly) {
			console.log(
				`[OK] release version parity -- VERSION, package.json, and CHANGELOG agree on ${info.packageVersion}`,
			);
			return 0;
		}
		// First the whole retained changelog, not just this release's range: older entries reach a
		// release body too. Then the exact notes, parsed on their own, in case a fragment reads
		// differently from the whole file (Morticia #100043). --check stays parity-only (#75689).
		const notes = formatReleaseNotes(info);
		if (reportBareMentions(info.changelogText, 'docs/CHANGELOG.md')) return 1;
		if (reportBareMentions(notes, 'the release notes')) return 1;
		const outputDir = join(rootDir, OUTPUT_DIR);
		await mkdir(outputDir, { recursive: true });
		const target = join(outputDir, OUTPUT_FILE);
		await Bun.write(target, notes);
		const scope =
			sinceVersion === undefined ? '' : `, covering everything since v${sinceVersion}`;
		const scanned = info.changelogText.split('\n').length;
		console.log(
			`[OK] Wrote ${OUTPUT_DIR}/${OUTPUT_FILE} for v${info.packageVersion}${scope}; ${scanned} changelog lines had no bare @mention`,
		);
		return 0;
	} catch (err) {
		console.error(`[FAIL] ${errorMessage(err)}`);
		return 2;
	}
}

/**
 * Print each bare @mention in a document with its version heading and line.
 * @param markdown The whole changelog the notes are cut from, or the notes themselves.
 * @param source What the line numbers count in.
 * @returns Whether any was found, which refuses the notes.
 */
function reportBareMentions(markdown: string, source: string): boolean {
	const mentions = findBareMentions(markdown);
	if (mentions.length === 0) return false;
	console.error('[FAIL] release notes carry bare @mentions; put each in a code span:');
	for (const { heading, line, mention } of mentions) {
		console.error(
			`- ${mention} under ${heading ?? 'no version heading'} (${source} line ${line})`,
		);
	}
	return true;
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			check: { type: 'boolean' },
			since: { type: 'string' },
			tag: { type: 'string' },
		},
		strict: true,
	});
	exit(await runReleaseNotes(cwd(), values.check === true, values.since, values.tag));
}
