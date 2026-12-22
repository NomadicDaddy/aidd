import { describe, expect, test } from 'bun:test';

import { join } from 'node:path';

import {
	discoverDistributedPaths,
	expectedPackagedTrackedSurfaces,
} from '../../scripts/lib/third-party-licenses/distributed-paths.ts';
import {
	gateConfig,
	hashedInputs,
	qcStep,
	qcStepNames,
	uncacheableReason,
} from '../_helpers/gate-config.ts';

const ROOT = join(import.meta.dir, '..', '..');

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
				'check:licenses',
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

	// check:licenses refuses a distributed file nobody classified. A file its inputs miss can be
	// added, removed or renamed while the gate replays an old pass, so the commit goes through: a
	// delivered commit-msg hook once reached main unclassified (#107791).
	test('check:licenses hashes every file it requires a classification for', async () => {
		const required = await discoverDistributedPaths(
			ROOT,
			expectedPackagedTrackedSurfaces(),
			[],
		);
		// A known positive for each kind the inputs once missed: a hook and a scaffold dot file.
		expect(required).toContain('scripts/smokestack/hooks/pre-commit');
		expect(required).toContain('scaffolding/.aidd/project.md');
		const hashed = await hashedInputs('check:licenses', ROOT);
		expect(required.filter((path) => !hashed.has(path))).toEqual([]);
	}, 30_000);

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
