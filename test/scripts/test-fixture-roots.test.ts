import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { declaredRootOutputs, newRootEntries } from '../../scripts/lib/test-run/root-entries.ts';

// test-fixture-roots-live-under-test-temp: two helpers and 18 test files built their fixture roots
// in the repository root (`.tmp-orchestrator-tests-*` and the like), and an interrupted run left
// fixture repositories in the checkout until that suite ran again. Fixtures live under testTempRoot.

const repoRoot = join(import.meta.dir, '..', '..');

/**
 * Every name test/ gives the repository root (Morticia L-1 on 9016fd03 found ROOT, AIDD_ROOT,
 * REPO_ROOT and repositoryRoot besides the first four). A new spelling is still caught at run time:
 * run-tests.ts fails any run that leaves a new entry in the root.
 */
const ROOT_NAMES =
	'import\\.meta\\.dir|rootDir|repoRoot|projectRoot|repositoryRoot|ROOT|AIDD_ROOT|REPO_ROOT|process\\.cwd\\(\\)|cwd\\(\\)';

/**
 * A fixture root in the checkout: a join or resolve from the repository root whose path holds a
 * `.tmp` segment, or a template literal that puts `.tmp` straight after the root.
 */
const REPOSITORY_TMP_PATH = new RegExp(
	`\\b(?:join|resolve)\\(\\s*(?:${ROOT_NAMES})\\s*,[^)]*?['"\`]\\.tmp|\`\\$\\{(?:${ROOT_NAMES})\\}[/\\\\]\\.tmp`,
);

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
			"const tmpRoot = join(ROOT, '.tmp-x');",
			"const tmpRoot = join(AIDD_ROOT, '.tmp-x');",
			"const tmpRoot = join(REPO_ROOT, '.tmp-x');",
			"const tmpRoot = join(repositoryRoot, '.tmp-x');",
			'const tmpRoot = `${repoRoot}/.tmp-x`;',
		])
			expect(REPOSITORY_TMP_PATH.test(line)).toBe(true);
		// A `.tmp` name inside a temp root, or as data, is not a repository path.
		for (const line of [
			"mkdirSync(join(root, '.tmp-smoke-qc-coverage'), { recursive: true });",
			"const tmpRoot = join(testTempRoot, 'doctor-tests');",
			"'.tmp-aidd-*',",
			// A name that merely ends in ROOT, such as testTempRoot or FIXTURE_ROOT, is not the root.
			"const tmpRoot = join(FIXTURE_ROOT, '.tmp-x');",
			'const tmpRoot = `${testTempRoot}/.tmp-x`;',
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

	// Roger #62326: the coverage directory is resolved as Bun resolves it, against the project root.
	describe('declaredRootOutputs', () => {
		const project = join(repoRoot, 'fixture-project');
		const outputs = (...args: string[]) => [...declaredRootOutputs(args, project)];

		test('a relative directory exempts its first segment', () => {
			expect(outputs('--coverage', '--coverage-dir', '.tmp-smoke-qc-coverage')).toEqual([
				'.tmp-smoke-qc-coverage',
			]);
			expect(outputs('--coverage-dir=./cov/lcov')).toEqual(['cov']);
		});

		test('an absolute directory inside the checkout exempts its first segment', () => {
			expect(outputs('--coverage-dir', join(project, 'reports', 'cov'))).toEqual(['reports']);
		});

		test('a directory outside the checkout exempts nothing', () => {
			expect(outputs('--coverage-dir', join(repoRoot, 'elsewhere'))).toEqual([]);
			expect(outputs('--coverage-dir=../sibling')).toEqual([]);
		});

		test("an lcov run with no directory exempts Bun's default coverage folder", () => {
			expect(outputs('--coverage', '--coverage-reporter=lcov')).toEqual(['coverage']);
			expect(outputs('--coverage', '--coverage-reporter', 'text,lcov')).toEqual(['coverage']);
			// The text reporter only prints, so it writes nothing to exempt.
			expect(outputs('--coverage')).toEqual([]);
			expect(outputs('--coverage', '--coverage-reporter=text')).toEqual([]);
		});

		test('the last --coverage-dir wins, as in Bun', () => {
			expect(outputs('--coverage-dir', 'first', '--coverage-dir', 'second')).toEqual([
				'second',
			]);
		});

		test('an exempt folder is the only new entry allowed', () => {
			const declared = declaredRootOutputs(['--coverage-dir', 'cov'], project);
			expect(newRootEntries(new Set(), ['cov', '.tmp-x'], declared)).toEqual(['.tmp-x']);
		});
	});
});
