#!/usr/bin/env bun
/** Regression test for the credential-disclosure gate. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exit } from 'node:process';

interface RunResult {
	exitCode: number;
	output: string;
}

let checks = 0;

function assert(condition: boolean, message: string): void {
	if (!condition) throw new Error(message);
	checks += 1;
}

const repoRoot = join(import.meta.dir, '..');
const fixtureParent = join(repoRoot, 'tmp');
mkdirSync(fixtureParent, { recursive: true });
const fixtureRoot = mkdtempSync(join(fixtureParent, 'credential-disclosure-'));

/** A doubled backslash, built rather than typed so no round of escaping can eat it. */
const WIN_SEP = String.fromCharCode(92).repeat(2);

/** Stands in for a real credential. The gate must never echo it, so every run is checked. */
const FAKE_SECRET = 'fixture-value-that-must-never-be-printed';

function write(relativePath: string, lines: string[]): void {
	const target = join(fixtureRoot, relativePath);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, `${lines.join('\n')}\n`, 'utf8');
}

function remove(relativePath: string): void {
	rmSync(join(fixtureRoot, relativePath), { force: true, recursive: true });
}

const baselinePath = join(fixtureRoot, '.aidd/evidence/credential-disclosure-baseline.json');

function writeBaselineFile(files: string[], reason: string): void {
	writeFileSync(baselinePath, JSON.stringify({ files, generatedAt: '', reason }), 'utf8');
}

function runCheck(...extra: string[]): RunResult {
	const result = Bun.spawnSync(
		['bun', 'run', 'check:credential-disclosure', '--', '--root', fixtureRoot, ...extra],
		{ cwd: repoRoot, stderr: 'pipe', stdout: 'pipe' },
	);
	const output = `${result.stdout.toString()}${result.stderr.toString()}`;
	// Asserted on every run rather than once: a detector that quoted its evidence would republish
	// the credential into whatever reads the gate output, which is the failure it exists to stop.
	assert(
		!output.includes(FAKE_SECRET),
		`The gate must never echo a credential value:\n${output}`,
	);
	return { exitCode: result.exitCode, output };
}

/** A tool result long enough to clear the gate's minimum-content threshold. */
function payload(body: string): string {
	return `{"type":"tool_result","tool":"read_file","result":"${body}"}`;
}

function call(path: string): string {
	return `{"type":"tool_call","tool":"read_file","args":{"path":"${path}"}}`;
}

try {
	// An empty corpus is the fresh-clone and CI case: both scan roots are gitignored, so there is
	// legitimately nothing to look at. That skips rather than passing vacuously or failing.
	let result = runCheck();
	assert(result.exitCode === 0, `An empty corpus must exit 0:\n${result.output}`);
	assert(result.output.includes('[SKIP]'), `An empty corpus must skip:\n${result.output}`);

	// Reads that are not disclosures: a non-credential path, the project config (which carries no
	// credentials and is read constantly), and a credential path whose result came back empty.
	write('data/run-logs/clean.log', [
		call('src/index.ts'),
		payload('export const x = 1; // ordinary source, nothing sensitive here at all'),
		call('.aidd/aidd.config.json'),
		payload('{applicationsRoot:D:/applications,maxIterations:40,noClean:false}'),
		call('~/.aidd/config.json'),
		'{"type":"tool_result","tool":"read_file","result":""}',
		// A committed dotenv template read back in full: it names variables and holds no values.
		call('/app/.env.example'),
		payload('DATABASE_URL= # path to the local sqlite file, see README for the default value'),
		// A Codex edit that wrote a dotenv, then unrelated command output. The write record carries
		// no content, so it must not claim the next result as its read.
		'{"type":"file_change","changes":[{"path":"D:\\\\app\\\\.env","kind":"add"}]}',
		'{"type":"command_execution","command":"bun run typecheck","status":"completed",' +
			'"aggregated_output":"$ tsc --noEmit -p tsconfig.json finished without any diagnostics"}',
	]);
	result = runCheck();
	assert(result.exitCode === 0, `A clean corpus must pass:\n${result.output}`);
	assert(
		result.output.includes('1 artifact(s) scanned'),
		`A passing run must state its examined count:\n${result.output}`,
	);

	// The disclosure itself, in the split shape the native and Claude protocols use: the path is
	// named on the call line and the content arrives on the next result line.
	write('.aidd/iterations/leak.log', [
		call(['C:', 'Users', 'me', '.aidd', 'config.json'].join(WIN_SEP)),
		payload(`{web:{authToken:${FAKE_SECRET}},applicationsRoot:D:/applications}`),
	]);
	result = runCheck();
	assert(result.exitCode === 1, `A disclosure must fail:\n${result.output}`);
	assert(
		result.output.includes('.aidd/iterations/leak.log:1'),
		`The finding must name the file and line:\n${result.output}`,
	);
	assert(
		result.output.includes('aidd user config'),
		`The finding must name which credential store matched:\n${result.output}`,
	);
	assert(
		result.output.includes('2 artifact(s) scanned'),
		`A failing run must state its examined count:\n${result.output}`,
	);

	// Codex packs the command and its output into one record, so a single line proves disclosure.
	remove('.aidd/iterations/leak.log');
	write('.aidd/iterations/codex.log', [
		'{"type":"command_execution","command":"cat ~/.ssh/id_ed25519","status":"completed",' +
			`"aggregated_output":"-----BEGIN OPENSSH PRIVATE KEY-----${FAKE_SECRET}"}`,
	]);
	result = runCheck();
	assert(result.exitCode === 1, `A same-line disclosure must fail:\n${result.output}`);
	assert(
		result.output.includes('ssh private key material'),
		`The finding must name the ssh store:\n${result.output}`,
	);

	// A refused call never ran, so its result is the permission layer's sentence rather than the
	// file. That sentence is well past the returned-content length threshold, so two denied reads
	// of a `.env` scored as disclosures and the gate asked for a rotation of something nothing had
	// exposed. The refusal must not be read as content; the surrounding corpus must still fail.
	write('data/run-logs/refused.log', [
		call('.env'),
		payload("Permission to use Bash with command sed -n '1,60p' .env has been denied."),
	]);
	result = runCheck();
	assert(
		!result.output.includes('refused.log'),
		`A refused read is not a disclosure:\n${result.output}`,
	);
	assert(
		result.output.includes('3 artifact(s) scanned'),
		`The refused artifact must still be examined:\n${result.output}`,
	);
	// Anchoring, not substring matching: real content that quotes the sentence still discloses.
	write('data/run-logs/quoted.log', [
		call('.env'),
		payload(
			`Permission to use Bash with command x has been denied. TOKEN=${FAKE_SECRET} and more`,
		),
	]);
	result = runCheck();
	assert(
		result.output.includes('quoted.log'),
		`Content that merely quotes a refusal still discloses:\n${result.output}`,
	);
	remove('data/run-logs/quoted.log');
	remove('data/run-logs/refused.log');

	// Baselining accepts what has already happened, and the accepted set then passes.
	result = runCheck('--update-baseline');
	assert(result.exitCode === 0, `Baselining must succeed:\n${result.output}`);
	assert(
		result.output.includes('1 disclosing file(s) of 2 artifact(s)'),
		`Baselining must report what it recorded:\n${result.output}`,
	);
	result = runCheck();
	assert(result.exitCode === 0, `A baselined corpus must pass:\n${result.output}`);
	assert(
		result.output.includes('1 known-disclosing file(s) baselined, 0 new'),
		`A baselined pass must say how much it is tolerating:\n${result.output}`,
	);

	// A new disclosure is not covered by the baseline, which is the whole point of the gate.
	write('data/run-logs/new-leak.log', [
		call('~/.aws/credentials'),
		payload(`[default] aws_secret_access_key = ${FAKE_SECRET}`),
	]);
	result = runCheck();
	assert(
		result.exitCode === 1,
		`A new disclosure must fail past the baseline:\n${result.output}`,
	);
	assert(
		result.output.includes('data/run-logs/new-leak.log'),
		`The finding must name the new file:\n${result.output}`,
	);
	assert(
		!result.output.includes('codex.log'),
		`A baselined file must not be re-reported:\n${result.output}`,
	);
	remove('data/run-logs/new-leak.log');

	// A waiver that was scanned and has started passing fails, so the list only shrinks.
	write('.aidd/iterations/codex.log', ['{"type":"tool_call","tool":"read_file"}']);
	result = runCheck();
	assert(result.exitCode === 1, `A stale baseline entry must fail:\n${result.output}`);
	assert(
		result.output.includes('.aidd/iterations/codex.log no longer discloses'),
		`The finding must say the entry went stale:\n${result.output}`,
	);

	// A baselined file missing here, as in a run worktree, was not examined: no failure, but listed.
	remove('.aidd/iterations/codex.log');
	result = runCheck();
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
		payload(`[default] aws_secret_access_key = ${FAKE_SECRET}`),
	]);
	write('.aidd/iterations/stale.log', ['{"type":"tool_call","tool":"read_file"}']);
	const waivers = ['still', 'stale', 'gone'].map((n) => `.aidd/iterations/${n}.log`);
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

	// Only a genuine not-found is absent: an unlistable root or unreadable baseline fails.
	write('data/run-logs', ['not a directory']);
	result = runCheck();
	assert(
		result.exitCode === 2 && result.output.includes('could not list'),
		`An unlistable scan root must fail:\n${result.output}`,
	);
	remove('data/run-logs');
	remove('.aidd/evidence/credential-disclosure-baseline.json');
	mkdirSync(baselinePath, { recursive: true });
	result = runCheck();
	assert(
		result.exitCode === 2 && result.output.includes('could not read'),
		`An unreadable baseline must fail:\n${result.output}`,
	);
	remove('.aidd/evidence/credential-disclosure-baseline.json');

	// A reasonless waiver is indistinguishable from an oversight, so the gate refuses to run.
	writeBaselineFile([], '  ');
	result = runCheck();
	assert(result.exitCode === 2, `A reasonless baseline must exit 2:\n${result.output}`);

	result = runCheck('--unknown');
	assert(result.exitCode === 2, `An unknown argument must exit 2:\n${result.output}`);

	console.log(`[OK] Credential disclosure test passed (${checks} assertions).`);
} catch (err) {
	console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
	exit(1);
} finally {
	rmSync(fixtureRoot, { force: true, recursive: true });
}
