/**
 * The baseline-classification cases of `scripts/test-credential-disclosure.ts`, kept apart so
 * that test stays within the line limit. They run against the same fixture, in order, after the
 * stale case has left `.aidd/iterations/codex.log` as the one baselined, now-clean artifact.
 *
 * A baselined artifact is classified three ways: still disclosing (tolerated), scanned and clean
 * (stale, fails), or genuinely missing (absent: not examined, listed by path, no failure). Only
 * `--update-baseline` prunes, and only a not-found counts as absent.
 */
import { mkdirSync } from 'node:fs';

export interface BaselineFixture {
	readonly assert: (condition: boolean, message: string) => void;
	readonly baselinePath: string;
	readonly call: (path: string) => string;
	readonly payload: (body: string) => string;
	readonly remove: (relativePath: string) => void;
	readonly runCheck: (...extra: string[]) => { exitCode: number; output: string };
	readonly secret: string;
	readonly write: (relativePath: string, lines: string[]) => void;
	readonly writeBaselineFile: (files: unknown[], reason: string) => void;
}

const CLEAN_ARTIFACT = ['{"type":"tool_call","tool":"read_file"}'];

export function runBaselineCases(fixture: BaselineFixture): void {
	const { assert, call, payload, remove, runCheck, write, writeBaselineFile } = fixture;

	// A baselined file missing here, as in a run worktree, was not examined: no failure, but listed.
	remove('.aidd/iterations/codex.log');
	let result = runCheck();
	assert(
		result.exitCode === 0 &&
			result.output.includes('- .aidd/iterations/codex.log') &&
			result.output.includes('1 baselined file(s) not examined (absent)'),
		`An absent baselined file must be listed by path and counted:\n${result.output}`,
	);
	result = runCheck('--update-baseline');
	assert(
		result.exitCode === 0 &&
			result.output.includes('dropped .aidd/iterations/codex.log (absent)'),
		`--update-baseline must drop and name an absent entry:\n${result.output}`,
	);
	result = runCheck();
	assert(
		result.exitCode === 0 && !result.output.includes('not examined'),
		`A pruned entry must no longer be listed:\n${result.output}`,
	);

	// A mixed corpus: one still-disclosing waiver, one scanned-clean waiver, one absent waiver.
	write('.aidd/iterations/still.log', [
		call('~/.aws/credentials'),
		payload(`[default] aws_secret_access_key = ${fixture.secret}`),
	]);
	write('.aidd/iterations/stale.log', CLEAN_ARTIFACT);
	const waivers = ['still', 'stale', 'gone'].map((name) => `.aidd/iterations/${name}.log`);
	writeBaselineFile(waivers, 'fixture');
	result = runCheck();
	assert(
		result.exitCode === 1 &&
			result.output.includes('.aidd/iterations/stale.log no longer discloses') &&
			result.output.includes('- .aidd/iterations/gone.log') &&
			!result.output.includes('still.log no longer discloses'),
		`Each waiver must be classified on its own:\n${result.output}`,
	);
	remove('.aidd/iterations/stale.log');
	result = runCheck();
	assert(
		result.exitCode === 0 &&
			result.output.includes('2 baselined file(s) not examined (absent)'),
		`With only absent and disclosing waivers the corpus must pass:\n${result.output}`,
	);

	// Zero artifacts with a baseline is skipped coverage, never a clean pass of the waivers.
	remove('.aidd/iterations');
	remove('data/run-logs');
	result = runCheck();
	assert(
		result.exitCode === 0 &&
			result.output.includes('[SKIP]') &&
			result.output.includes('3 baselined file(s) not present here'),
		`Zero artifacts must skip and list the waivers it could not examine:\n${result.output}`,
	);
	// An explicit refresh still prunes when nothing is left to scan, and names what it drops.
	result = runCheck('--update-baseline');
	assert(
		result.exitCode === 0 &&
			result.output.includes('dropped .aidd/iterations/gone.log (absent)') &&
			result.output.includes('dropped 0 cleared and 3 absent entr(ies)'),
		`--update-baseline must prune an all-absent baseline:\n${result.output}`,
	);
	result = runCheck();
	assert(
		result.output.includes('[SKIP]') && !result.output.includes('not examined'),
		`A pruned all-absent baseline must leave nothing listed:\n${result.output}`,
	);

	// Every entry must be an artifact path under a scan root, checked before any probe, so an
	// invalid entry fails the same way whether something exists at that path or not.
	write('notes/present.log', CLEAN_ARTIFACT);
	const invalidEntries: unknown[][] = [
		['notes/present.log'],
		['notes/missing.log'],
		['.aidd/iterations/../escape.log'],
		['.aidd/iterations/not-an-artifact.txt'],
		[42],
	];
	for (const entries of invalidEntries) {
		writeBaselineFile(entries, 'fixture');
		for (const mode of [[], ['--update-baseline']]) {
			result = runCheck(...mode);
			assert(
				result.exitCode === 2 && result.output.includes('not artifact paths'),
				`Invalid entry ${JSON.stringify(entries)} must fail ${mode.join(' ')}:\n${result.output}`,
			);
		}
	}
	remove('notes');
	remove('.aidd/evidence/credential-disclosure-baseline.json');

	// Only a genuine not-found is absent: an unlistable root or unreadable baseline fails.
	write('data/run-logs', ['not a directory']);
	result = runCheck();
	assert(
		result.exitCode === 2 && result.output.includes('could not list'),
		`An unlistable scan root must fail:\n${result.output}`,
	);
	remove('data/run-logs');
	remove('.aidd/evidence/credential-disclosure-baseline.json');
	mkdirSync(fixture.baselinePath, { recursive: true });
	result = runCheck();
	assert(
		result.exitCode === 2 && result.output.includes('could not read'),
		`An unreadable baseline must fail:\n${result.output}`,
	);
	remove('.aidd/evidence/credential-disclosure-baseline.json');
}
