import type { GitCommitSummary, WindowCommit } from './commit-types.ts';

import { gitOutput } from './git-exec.ts';

/** The commits from `before` to `after` with their times, oldest first, or undefined when git can't
 * list them. */
export async function listWindowCommits(
	projectDir: string,
	before: string | undefined,
	after: string | undefined,
	notBeforeMs?: number,
): Promise<undefined | WindowCommit[]> {
	if (after === undefined || before === after) return [];
	// `before === undefined` means the project HEAD did not resolve at iteration start — a fresh
	// `git init` with no initial commit, which is the initializer phase's starting point. Every
	// commit now reachable from `after` was created during this run, so attribute the whole
	// history from the root instead of returning []. Using the bare `after` ref (rather than a
	// `before..after` range) walks back to the first commit.
	const range = before === undefined ? after : `${before}..${after}`;
	const output = await gitOutput(projectDir, [
		'log',
		'--reverse',
		'--format=%H%x09%ct%x09%s',
		range,
	]);
	if (output === undefined) return undefined;
	return output
		.split(/\r?\n/)
		.map((line): undefined | WindowCommit => {
			const [hash, committedAtSeconds, ...subjectParts] = line.split('\t');
			if (!hash || committedAtSeconds === undefined || subjectParts.length === 0)
				return undefined;
			const committedAtMs = Number.parseInt(committedAtSeconds, 10) * 1000;
			// Git timestamps have one-second precision. Keep commits from the iteration's start second,
			// but reject older commits exposed by a stale/racing HEAD baseline.
			if (notBeforeMs !== undefined && committedAtMs + 1000 < notBeforeMs) return undefined;
			return { committedAtMs, hash, subject: subjectParts.join('\t') };
		})
		.filter((entry): entry is WindowCommit => entry !== undefined);
}

/** listWindowCommits without the times, for callers that only name the commits. */
export async function listGitCommitsStrict(
	...range: Parameters<typeof listWindowCommits>
): Promise<GitCommitSummary[] | undefined> {
	return (await listWindowCommits(...range))?.map(({ hash, subject }) => ({ hash, subject }));
}
