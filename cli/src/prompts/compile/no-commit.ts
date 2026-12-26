import type { PromptPlan } from 'aidd-shared/plan/types';

// refresh-project-artifacts leaves its edits for the project's lead and commits nothing. This is the
// one place that knows it: the prompt, the wind-down note and the run-end checks all ask here, so
// aidd never orders a commit it then reports (refresh-runs-make-no-commits).

export const refreshSkillId = 'refresh-project-artifacts';

/** Directive mode is required as well as the skill id, as for a consolidation run: an audit flag wins
 * mode selection while the skill id survives. */
export function commitsNothing(plan: PromptPlan): boolean {
	return plan.mode === 'directive' && plan.skillId === refreshSkillId;
}

/** Stands in for `_common/artifact-git-policy.md`, which tells every other run to commit. */
export const noCommitGitPolicy = `### GIT POLICY: THIS RUN COMMITS NOTHING

The skill of this run leaves its edits for the project's lead to review.

1. Never run \`git add\` or \`git commit\`, for tracked files and \`.aidd/\` metadata alike. This overrides any general instruction in this prompt about commits.
2. Leave every edit, tracked \`.aidd/\` artifacts included, in the working tree, and list each documentation and changelog path in your report. They are not unresolved work.
3. Update and validate the required \`.aidd/\` artifacts on disk. aidd commits its own run records where the project tracks them.
4. Never change \`.gitignore\`.`;

const backendCommitOrders: readonly (readonly [string, string])[] = [
	[
		'- Commit all work before ending',
		'- Leave your edits uncommitted in the working tree: this run commits nothing',
	],
	['git add <specific-files>\ngit commit -m "type(scope): description"\n', ''],
];

/** The backend fragment without its orders to commit, for a run that commits nothing. */
export function withoutCommitOrder(backend: string): string {
	return backendCommitOrders.reduce(
		(text, [order, replacement]) => text.replace(order, replacement),
		backend.replaceAll('\r\n', '\n'),
	);
}
