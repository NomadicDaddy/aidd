import { removeTempTree } from '../../../shared/src/lib/remove-temp-tree.ts';

// The no-project harness's last cleanup step (remediation-20261127-no-project-launch-cleanup-
// ebusy-under-full-suite-load, the plain fix Steward chose at #69697). By the time this runs, the
// harness has closed its database and every run process it recorded has exited, or the test has
// already failed. A tree still busy after removeTempTree's retries then holds nothing the test
// owns, so it is left rather than failing the test: the suite's preload sweeps its own temp root
// at the start of every run, and older roots are swept once idle for an hour
// (scripts/lib/test-temp-root.ts). Production cleanup keeps removeTempTree's own behaviour.

/**
 * Removes a harness temp tree, or leaves it and says so when it is still busy after the retries.
 * Any other error is thrown as it was.
 * @param dir The tree.
 * @returns True when the tree was removed, false when it was left.
 */
export async function removeTempTreeOrLeave(dir: string): Promise<boolean> {
	try {
		await removeTempTree(dir);
		return true;
	} catch (error) {
		const code =
			typeof error === 'object' && error !== null && 'code' in error
				? String(error.code)
				: '';
		if (code !== 'EBUSY' && code !== 'ENOTEMPTY' && code !== 'EPERM') throw error;
		console.warn(
			`[no-project harness] left ${dir}: still ${code} after removeTempTree's retries, with the database closed and every recorded run process gone. The next test run's temp sweep removes it.`,
		);
		return false;
	}
}
