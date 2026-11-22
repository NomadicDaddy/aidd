import { readdirSync } from 'node:fs';

/**
 * A test run must leave the repository root as it found it: fixtures belong under testTempRoot
 * (test/_helpers/temp.ts), where the next run sweeps them, never beside the checkout's own files.
 * Two helpers once built fixture repositories in the root, and an interrupted run left them there
 * (test-fixture-roots-live-under-test-temp). This compares the root before and after a run, so it
 * catches a stray entry whatever the test named it.
 */

/** The root entries a run is told to write: the first path segment of its `--coverage-dir`. */
export function declaredRootOutputs(args: readonly string[]): Set<string> {
	const outputs = new Set<string>();
	for (const [index, arg] of args.entries()) {
		const value =
			arg === '--coverage-dir'
				? args[index + 1]
				: arg.startsWith('--coverage-dir=')
					? arg.slice('--coverage-dir='.length)
					: undefined;
		const first = value?.replace(/^\.[/\\]/, '').split(/[/\\]/)[0];
		if (first) outputs.add(first);
	}
	return outputs;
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
