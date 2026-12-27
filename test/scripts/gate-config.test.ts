import { describe, expect, test } from 'bun:test';

import { join } from 'node:path';

import { EXACT_PAIRS, REQUIRED_SCAFFOLD_PATHS } from '../../scripts/lib/scaffold-parity.ts';
import {
	discoverDistributedPaths,
	expectedPackagedTrackedSurfaces,
} from '../../scripts/lib/third-party-licenses/distributed-paths.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import {
	fastHashedInputs,
	gateConfig,
	hashedInputs,
	qcStep,
	qcStepNames,
	uncacheableReason,
} from '../_helpers/gate-config.ts';
import { testTempDir } from '../_helpers/temp.ts';

const ROOT = join(import.meta.dir, '..', '..');

function git(root: string, ...args: string[]): void {
	const run = Bun.spawnSync(['git', '-C', root, ...args], { stderr: 'pipe', windowsHide: true });
	if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
}

/** The files under root that check:licenses requires a classification for. */
function requiredByLicenceCheck(root: string): Promise<string[]> {
	return discoverDistributedPaths(root, expectedPackagedTrackedSurfaces(), []);
}

/** Those of them the gate would not hash for the step, by the gate's own file walk. */
async function unhashedByLicenceCheck(root: string): Promise<string[]> {
	const hashed = await hashedInputs('check:licenses', root);
	return (await requiredByLicenceCheck(root)).filter((path) => !hashed.has(path));
}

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

	// A package update that forgot the starter project passed the fast gate, and v3.13's one full
	// test went red on it hours later (#120684).
	test('the fast gate compares the starter project, without its install and its gate', async () => {
		const { fast } = gateConfig();
		expect(fast.steps).toContain('check:scaffold');
		expect(fast.replace?.['check:scaffold']?.run).toEqual([
			'bun',
			'run',
			'check:scaffold:parity',
		]);
		const hashed = await fastHashedInputs('check:scaffold', ROOT);
		const compared = [
			...REQUIRED_SCAFFOLD_PATHS,
			...EXACT_PAIRS.flat(),
			'.prettierrc',
			'frontend/package.json',
			'package.json',
		];
		expect(compared.filter((path) => !hashed.has(path))).toEqual([]);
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
		const required = await requiredByLicenceCheck(ROOT);
		expect(required).toContain('scripts/smokestack/hooks/pre-commit');
		expect(await unhashedByLicenceCheck(ROOT)).toEqual([]);
	}, 30_000);

	test('check:licenses hashes a new dot file or dot folder in any distributed folder', async () => {
		const root = await testTempDir('aidd-licence-inputs-');
		try {
			const surfaces = expectedPackagedTrackedSurfaces();
			const folders = [
				...surfaces.catalogRoots,
				...surfaces.publicDocumentRoots,
				...surfaces.publicStaticAssetRoots,
			];
			const planted = folders.flatMap((folder) => [
				`${folder}/.hidden`,
				`${folder}/.folder/nested/file.txt`,
				`${folder}/plain/.hidden`,
			]);
			for (const path of planted) await Bun.write(join(root, path), '');
			git(root, 'init', '-q');

			expect(await requiredByLicenceCheck(root)).toEqual(planted.sort());
			expect(await unhashedByLicenceCheck(root)).toEqual([]);
		} finally {
			await removeTempTree(root);
		}
	});

	test('check:licenses hashes an ignored file once git tracks it, though nothing on disk changed', async () => {
		const root = await testTempDir('aidd-licence-membership-');
		try {
			const path = 'skills/example/notes.txt';
			await Bun.write(join(root, '.gitignore'), 'notes.txt\n');
			await Bun.write(join(root, path), 'unchanged');
			git(root, 'init', '-q');
			expect(await requiredByLicenceCheck(root)).toEqual([]);
			expect((await hashedInputs('check:licenses', root)).has(path)).toBe(false);

			git(root, 'add', '--force', path);
			expect(await requiredByLicenceCheck(root)).toEqual([path]);
			expect(await unhashedByLicenceCheck(root)).toEqual([]);
		} finally {
			await removeTempTree(root);
		}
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
