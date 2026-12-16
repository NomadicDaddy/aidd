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

/** One guarded path a landing commit touches, read against that commit's first parent. */
export interface LandingTouch {
	commit: string;
	path: string;
	status: string;
}

/** Why canonical must not move: commits that touch guarded paths, every one of them, or a reason
 * the landing couldn't be checked at all. */
export type LandingRefusal = { reason: string } | { touched: LandingTouch[] };

/**
 * Why canonical must not move from `live` to `destination`, or undefined when it may: the commits
 * that would newly reach canonical can't be listed or read, or some of them, each read against its
 * first parent, touch guarded paths.
 */
export async function landingRefusal(
	projectDir: string,
	live: string,
	destination: string,
	guarded: readonly string[],
): Promise<LandingRefusal | undefined> {
	const listed = await listNewCommits(projectDir, live, destination);
	if (listed === undefined)
		return { reason: `the commits ${live}..${destination} could not be listed` };
	const guardedPaths = new Set(guarded);
	const touched: LandingTouch[] = [];
	for (const commit of listed) {
		const changes = await gitCommitPathChangesStrict(projectDir, commit, { firstParent: true });
		if (changes === undefined) return { reason: `commit ${commit} could not be read` };
		for (const { path, status } of changes) {
			if (guardedPaths.has(path)) touched.push({ commit, path, status });
		}
	}
	return touched.length === 0 ? undefined : { touched };
}

/** A guarded path a landing commit touches, and where that commit came from: the run branch (a
 * commit that escaped the in-run guard), or the scratch merge, which the conflict resolver made
 * when it ran ('conflict-resolution') and git made on its own otherwise ('scratch-merge'). */
export interface RefusedLanding extends LandingTouch {
	origin: 'conflict-resolution' | 'run-branch' | 'scratch-merge';
}

/** The refusal in one line, for the merge-back log. */
export function describeRefusal(refusal: LandingRefusal): string {
	if ('reason' in refusal) return refusal.reason;
	return refusal.touched
		.map(({ commit, path, status }) => `commit ${commit} touches ${path} (${status})`)
		.join('; ');
}

/**
 * Each offending commit labelled by origin: on the run branch when the strict listing of the
 * checked tip's new commits holds it, otherwise from the scratch merge, credited to the conflict
 * resolver only when it ran (Roger #100138). Undefined when git can't produce that listing, which
 * the caller treats as blocked, never as a guess (Roger #100114).
 * @param resolved Whether the conflict resolver made the scratch merge.
 */
export async function labelRefusedLanding(
	projectDir: string,
	live: string,
	tip: string,
	touched: readonly LandingTouch[],
	resolved: boolean,
): Promise<RefusedLanding[] | undefined> {
	const onBranch = await listNewCommits(projectDir, live, tip);
	if (onBranch === undefined) return undefined;
	const branchCommits = new Set(onBranch);
	const mergeOrigin = resolved ? 'conflict-resolution' : 'scratch-merge';
	return touched.map((touch) => ({
		...touch,
		origin: branchCommits.has(touch.commit) ? 'run-branch' : mergeOrigin,
	}));
}

/**
 * The commits reachable from `destination` but not from `live`, or undefined when git can't list
 * them. Merge-back also reads which offending commits came from the run branch with this, so an
 * unreadable listing never reads as "not on the branch" (Roger #100114).
 */
export async function listNewCommits(
	projectDir: string,
	live: string,
	destination: string,
): Promise<string[] | undefined> {
	const listed = await gitOutput(projectDir, ['rev-list', destination, `^${live}`]);
	return listed?.split(/\r?\n/).filter((line) => line !== '');
}
