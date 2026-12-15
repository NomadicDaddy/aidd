import { describe, expect, test } from 'bun:test';

import { gateConfig, qcStep, qcStepNames, uncacheableReason } from '../_helpers/gate-config.ts';

// scripts/smokestack/smokestack.json is aidd's gate. The runner checks that the config is well
// formed; these hold what aidd decided about its contents when the gate moved onto the runner.
describe('the gate config', () => {
	test('the fast gate runs no test suite, no build and no project checks', () => {
		const { fast } = gateConfig();
		for (const name of fast.steps) {
			expect(name.startsWith('test')).toBe(false);
			expect(name.startsWith('build')).toBe(false);
		}
		expect(fast.steps).toEqual(
			expect.arrayContaining([
				'check:max-lines',
				'check:function-size',
				'typecheck',
				'format:check',
				'lint',
			]),
		);
		expect(fast.replace?.['lint']?.run).toEqual(['bun', 'run', 'lint:fast']);
	});

	test('both gates run typecheck before formatting', () => {
		const full = qcStepNames();
		const fast = gateConfig().fast.steps;
		expect(full.indexOf('typecheck')).toBeLessThan(full.indexOf('format:check'));
		expect(fast.indexOf('typecheck')).toBeLessThan(fast.indexOf('format:check'));
	});

	test('never replays exactly the steps whose inputs no repository hash covers', () => {
		const uncacheable = qcStepNames().filter((name) => uncacheableReason(name) !== null);
		expect(uncacheable.sort()).toEqual([
			'build:analyze',
			'check-application',
			'check:audit-artifact-hygiene',
			'check:credential-disclosure',
			'check:scaffold',
			'check:shared-core',
			'check:web-db-integrity',
			'prepare:test-run',
		]);
		for (const name of uncacheable) expect(uncacheableReason(name)?.trim()).not.toBe('');
	});

	test('the guard against a live test run comes straight before the test step', () => {
		// The test step can replay from the cache, which runs nothing; this step always runs.
		const names = qcStepNames();
		expect(names.indexOf('prepare:test-run')).toBe(names.indexOf('test') - 1);
	});

	test('the steps that read the frontend build key on what it wrote', () => {
		for (const name of [
			'check:media-provenance',
			'verify-minification',
			'check:critical-path',
		]) {
			expect(qcStep(name).cache['readsOutputs']).toEqual(['build:frontend']);
		}
	});
});
