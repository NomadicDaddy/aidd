import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { declaredRootOutputs, newRootEntries } from '../../scripts/lib/test-run/root-entries.ts';

// test-fixture-roots-live-under-test-temp: two helpers and 18 test files built their fixture roots
// in the repository root (`.tmp-orchestrator-tests-*` and the like), and an interrupted run left
// fixture repositories in the checkout until that suite ran again. Fixtures live under testTempRoot.

const repoRoot = join(import.meta.dir, '..', '..');

/**
 * A join or resolve whose first argument is the repository root (however a test spells it) and
 * whose path holds a `.tmp` segment: a fixture root in the checkout.
 */
const REPOSITORY_TMP_PATH =
	/\b(?:join|resolve)\(\s*(?:import\.meta\.dir|rootDir|repoRoot|projectRoot|process\.cwd\(\)|cwd\(\))\s*,[^)]*?['"`]\.tmp/;

describe('test fixture roots', () => {
	test('no file under test/ builds a fixture root in the repository', async () => {
		// Tracked files only: a glob would also walk whatever fixtures a run has left under test/.
		const listing = Bun.spawnSync(['git', 'ls-files', '--', 'test/*.ts'], { cwd: repoRoot });
		const files = listing.stdout
			.toString()
			.split('\n')
			.filter((file) => file !== '' && file !== 'test/scripts/test-fixture-roots.test.ts');
		expect(files.length).toBeGreaterThan(100);
		const texts = await Promise.all(
			files.map((file) => readFile(join(repoRoot, file), 'utf8')),
		);
		const offenders = files.filter((_, index) => REPOSITORY_TMP_PATH.test(texts[index]!));
		expect(offenders).toEqual([]);
		// Nearly a thousand files read under a busy parallel suite: the default 5 s is too tight.
	}, 30_000);

	test('the scan recognises every spelling of a repository fixture root', () => {
		for (const line of [
			"const tmpRoot = join(import.meta.dir, '..', '..', '.tmp-tests');",
			"const tmpRoot = join(rootDir, '.tmp-doctor-tests');",
			'const tmpRoot = join(rootDir, `.tmp-orchestrator-tests-${scope}`);',
			"const tmpRoot = resolve(process.cwd(), '.tmp-x');",
		])
			expect(REPOSITORY_TMP_PATH.test(line)).toBe(true);
		// A `.tmp` name inside a temp root, or as data, is not a repository path.
		for (const line of [
			"mkdirSync(join(root, '.tmp-smoke-qc-coverage'), { recursive: true });",
			"const tmpRoot = join(testTempRoot, 'doctor-tests');",
			"'.tmp-aidd-*',",
		])
			expect(REPOSITORY_TMP_PATH.test(line)).toBe(false);
	});
});

describe('newRootEntries', () => {
	test('reports what a run added to the root, sorted', () => {
		const before = new Set(['backend', 'package.json']);
		expect(
			newRootEntries(before, ['package.json', 'backend', '.tmp-z', '.tmp-a'], new Set()),
		).toEqual(['.tmp-a', '.tmp-z']);
		expect(newRootEntries(before, ['backend'], new Set())).toEqual([]);
	});

	test('allows only the coverage directory the run was told to write', () => {
		const declared = declaredRootOutputs([
			'--coverage',
			'--coverage-dir',
			'.tmp-smoke-qc-coverage',
		]);
		expect([...declared]).toEqual(['.tmp-smoke-qc-coverage']);
		expect([...declaredRootOutputs(['--coverage-dir=./cov/lcov'])]).toEqual(['cov']);
		expect(newRootEntries(new Set(), ['.tmp-smoke-qc-coverage', '.tmp-x'], declared)).toEqual([
			'.tmp-x',
		]);
	});
});
