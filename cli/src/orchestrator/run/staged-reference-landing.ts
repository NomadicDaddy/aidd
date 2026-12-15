import { gitOutput } from './git-exec.ts';
import { gitCommitPathChangesStrict } from './git-file-changes.ts';

// The staged-reference check at the moment canonical moves (runs-never-commit-staged-skill-
// references): before merge-back fast-forwards the project's branch onto a commit, every commit that
// fast-forward would newly bring to canonical is read, so a commit the guard never saw, such as the
// one a conflict resolver writes, can't land a staged copy.

/** What merge-back checks a landing against: the run branch commit the guard read the run's
 * commits up to, and the paths no commit reaching canonical may touch. */
export interface MergeCheck {
	guarded: readonly string[];
	tip: string;
}

/**
 * Why canonical must not move from `live` to `destination`, or undefined when it may: the commits
 * that would newly reach canonical can't be listed or read, or one of them, read against its first
 * parent, touches a guarded path.
 */
export async function landingRefusal(
	projectDir: string,
	live: string,
	destination: string,
	guarded: readonly string[],
): Promise<string | undefined> {
	const listed = await gitOutput(projectDir, ['rev-list', destination, `^${live}`]);
	if (listed === undefined) return `the commits ${live}..${destination} could not be listed`;
	const guardedPaths = new Set(guarded);
	for (const hash of listed.split(/\r?\n/).filter((line) => line !== '')) {
		const changes = await gitCommitPathChangesStrict(projectDir, hash, { firstParent: true });
		if (changes === undefined) return `commit ${hash} could not be read`;
		const touched = changes.find(({ path }) => guardedPaths.has(path));
		if (touched !== undefined)
			return `commit ${hash} touches ${touched.path} (${touched.status})`;
	}
	return undefined;
}
