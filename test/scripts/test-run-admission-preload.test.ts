import { describe, expect, test } from 'bun:test';

import { ISOLATED_HOME_ENV } from '../../scripts/lib/test-run/isolated-profile.ts';
import { runPreloadChild } from '../_helpers/preload-run.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, criterion 5: the real
// preload, in a real serial `bun test` on a throwaway root. An owned child is admitted even when
// its phase endpoint comes up late; a child carrying the run's token without proof refuses before
// any test body, and never takes its root's lock.

function envWithoutMarker(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env }; // allow-env-spread-policy
	delete env[ISOLATED_HOME_ENV];
	return env;
}

describe('the preload and its run', () => {
	// Admission passes, so the child reaches the isolation check that only an owned run gets.
	test('an owned child whose phase endpoint appears late is admitted', async () => {
		const run = await runPreloadChild({
			env: envWithoutMarker(),
			mode: 'late-phase',
			phaseDelayMs: 1_500,
		});
		expect(run.stderr).not.toContain('cannot run');
		expect(run.stderr).toContain('marker is missing');
		expect(run.bodyRan).toBe(false);
	}, 30_000);

	test('a nested bun test with an inherited token and no env of its own is refused', async () => {
		const run = await runPreloadChild({ env: envWithoutMarker(), mode: 'token-only' });
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain('started inside run');
		expect(run.bodyRan).toBe(false);
	}, 30_000);

	// Roger #102582 (1): the nested process has the serial phase's pid as its ppid and inherits its
	// nonce, but it is not that phase, so it is refused while the outer body runs on and its live
	// fixture survives.
	test('a bun test started by a serial test body is refused, and the outer run keeps its fixtures', async () => {
		const run = await runPreloadChild({ env: envWithoutMarker(), mode: 'nested' });
		expect(run.bodyRan).toBe(true);
		expect(run.exitCode).toBe(0);
		expect(run.nested?.exitCode).toBe(1);
		expect(run.nested?.stderr).toContain('started inside run');
		expect(run.nested?.innerBodyRan).toBe(false);
		expect(run.nested?.fixtureKept).toBe(true);
	}, 60_000);

	// Morticia #102609: the phase mark is found inside the checkout, so a nested run whose temp folder
	// points elsewhere still sees it.
	test('a nested bun test with its temp folder redirected is refused all the same', async () => {
		const run = await runPreloadChild({
			env: envWithoutMarker(),
			mode: 'nested',
			nestedTempDir: testTempDirSync('redirected-temp-'),
		});
		expect(run.bodyRan).toBe(true);
		expect(run.nested?.exitCode).toBe(1);
		expect(run.nested?.stderr).toContain('started inside run');
		expect(run.nested?.innerBodyRan).toBe(false);
		expect(run.nested?.fixtureKept).toBe(true);
	}, 60_000);

	test('a child whose run has lost its holder refuses loudly', async () => {
		const run = await runPreloadChild({ env: envWithoutMarker(), mode: 'lost-holder' });
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain('lost its lock holder');
		expect(run.bodyRan).toBe(false);
	}, 30_000);
});
