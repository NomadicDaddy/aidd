import { readdirSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/**
 * A test run must leave the repository root as it found it: fixtures belong under testTempRoot
 * (test/_helpers/temp.ts), where the next run sweeps them, never beside the checkout's own files.
 * Two helpers once built fixture repositories in the root, and an interrupted run left them there
 * (test-fixture-roots-live-under-test-temp). This compares the root before and after a run, so it
 * catches a stray entry whatever the test named it.
 */

/** Where Bun writes a file-producing coverage report when no `--coverage-dir` is given. */
const BUN_DEFAULT_COVERAGE_DIR = 'coverage';

/** The value of a `--name value` or `--name=value` option at `index`, or undefined. */
function optionValue(args: readonly string[], index: number, name: string): string | undefined {
	const arg = args[index]!;
	if (arg === name) return args[index + 1];
	return arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : undefined;
}

/**
 * The root entry a run is told to write, if any: its coverage directory, as Bun resolves it. That
 * is the last `--coverage-dir` given, resolved against the project root, or Bun's default
 * `coverage` when an lcov reporter writes files with no directory named. Only its first path
 * segment inside the checkout is exempt; a directory outside the checkout exempts nothing
 * (Roger #62326).
 * @param args The arguments the run passes to bun test.
 * @param projectRoot The repository root.
 * @returns The exempt root entry, in a set that is empty when there is none.
 */
export function declaredRootOutputs(args: readonly string[], projectRoot: string): Set<string> {
	let directory: string | undefined;
	let writesFiles = false;
	for (const index of args.keys()) {
		directory = optionValue(args, index, '--coverage-dir') ?? directory;
		const reporters = optionValue(args, index, '--coverage-reporter');
		if (reporters?.split(',').includes('lcov')) writesFiles = true;
	}
	const target = directory ?? (writesFiles ? BUN_DEFAULT_COVERAGE_DIR : undefined);
	if (target === undefined) return new Set();
	const inside = relative(projectRoot, resolve(projectRoot, target));
	if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return new Set();
	return new Set([inside.split(/[/\\]/)[0]!]);
}

/**
 * The entries in the repository root now.
 * @param root The repository root.
 * @returns Its entry names.
 */
export function rootEntries(root: string): Set<string> {
	return new Set(readdirSync(root));
}

/**
 * The root entries a run added, other than the ones it was told to write.
 * @param before The root's entries when the run started.
 * @param after The root's entries when it ended.
 * @param declared The outputs the run was told to write.
 * @returns The added entries, sorted.
 */
export function newRootEntries(
	before: ReadonlySet<string>,
	after: Iterable<string>,
	declared: ReadonlySet<string>,
): string[] {
	return [...after].filter((name) => !before.has(name) && !declared.has(name)).sort();
}
