import type { StopReason } from 'aidd-shared/orchestrator/result';

import { scrubSecrets } from 'aidd-shared/lib/secretScrubber';
import { landCommand } from 'aidd-shared/runs/land-command';
import { stripAnsi } from 'aidd-shared/text/ansi';

import type { RefusedLanding } from './staged-reference-landing.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';

import { auditIntegritySummary } from './audit-worktree.ts';

/** What a worktree finalization's exit-code override makes of the run's stop reason and summary. */
export interface FinalizationOutcome {
	stopReason: StopReason;
	summary: string;
}

/**
 * The stop reason and summary a run ends with when worktree finalization overrides its exit code:
 * an audit integrity failure, a `.aidd` metadata conflict, merge-back refusing commits that touch
 * staged references, a git hook refusing the merge, or any other parked merge. Each says what
 * happened and what to do, so a refusal never gets a conflict's "resolve the run branch" advice.
 * @param summary The run's summary before finalization.
 * @param finalization The finalization, whose `overrideExitCode` is set.
 * @param exitCode That override.
 * @param projectDir The project the run worked for.
 */
export function finalizationOutcome(
	summary: string,
	finalization: WorktreeFinalization,
	exitCode: number,
	projectDir: string,
): FinalizationOutcome {
	if (finalization.auditIntegrity !== undefined) {
		return {
			stopReason: 'exit_error',
			summary: auditIntegritySummary(summary, exitCode, finalization.auditIntegrity),
		};
	}
	if (finalization.metadataConflict !== undefined) {
		// A `.aidd` metadata conflict parked the run (not a git merge conflict): a dedicated stop
		// reason keeps the two machine-distinguishable, and the summary surfaces the conflicting
		// paths so the operator knows which metadata diverged.
		const paths = finalization.metadataConflict.join(', ');
		return {
			stopReason: 'metadata_conflict_parked',
			summary: `${summary}; worktree metadata conflict — concurrent canonical change to: ${paths} (exit ${exitCode}).`,
		};
	}
	if (finalization.landingRefusal !== undefined) {
		const { branch, dir, refused } = finalization.landingRefusal;
		return {
			stopReason: 'staged_reference_landing_refused',
			summary: `${summary}; ${landingRefusalSummary(refused)} Canonical was left untouched; run branch ${branch} is preserved at ${dir} (exit ${exitCode}).`,
		};
	}
	if (finalization.hookRefusal !== undefined) {
		const { branch, dir, message } = finalization.hookRefusal;
		return {
			stopReason: 'merge_hook_refused',
			summary: `${summary}; a git hook, or git itself, refused the merge commit, and no file is in conflict. It said: ${hookSaid(message)} Canonical was left untouched; run branch ${branch} is preserved at ${dir}. Correct what it names, then merge the branch by hand (exit ${exitCode}).`,
		};
	}
	return (
		holdOutcome(summary, finalization, exitCode, projectDir) ?? {
			stopReason: 'merge_conflict_parked',
			summary: `${summary}; worktree merge parked — resolve the run branch manually (exit ${exitCode}).`,
		}
	);
}

// A --hold run: held for review, or kept without being held. A refused landing at hold time keeps
// its own outcome above, so this never replaces it.
function holdOutcome(
	summary: string,
	finalization: WorktreeFinalization,
	exitCode: number,
	projectDir: string,
): FinalizationOutcome | undefined {
	if (finalization.held !== undefined) {
		const { branch, dir, head, runId, session } = finalization.held;
		// A session's steps may still join its hold, so its land waits for the session's end, where
		// the session report names it; a lone held run names its own.
		const close =
			session === undefined
				? `main unchanged. Land it with ${landCommand(projectDir, runId)} (exit ${exitCode}).`
				: `main unchanged (exit ${exitCode}).`;
		return {
			stopReason: 'held_for_review',
			summary: `${summary}; held on branch ${branch} at ${head} for review in locked worktree ${dir}; ${close}`,
		};
	}
	if (finalization.withheldReason === undefined) return undefined;
	return {
		stopReason: 'merge_conflict_parked',
		summary: `${summary}; hold withheld: ${finalization.withheldReason}. Nothing was merged or held; the worktree is kept for a person (exit ${exitCode}).`,
	};
}

/** How much of a hook's output a summary carries. */
const HOOK_MESSAGE_LIMIT = 1000;

// A refusal can quote the very secret it refused, so secrets go before the text is cut: a cut
// through one would leave a piece that no rule recognizes.
function hookSaid(message: string): string {
	const text = scrubSecrets(stripAnsi(message))
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '')
		.join(' / ');
	if (text === '') return '(nothing)';
	return text.length > HOOK_MESSAGE_LIMIT ? `${text.slice(0, HOOK_MESSAGE_LIMIT)}…` : text;
}

// The resolver is named only when it made the merge; git's own merge is the scratch merge.
const originNames: Readonly<Record<RefusedLanding['origin'], string>> = {
	'conflict-resolution': "conflict resolver's merge",
	'run-branch': 'run branch',
	'scratch-merge': 'scratch merge',
};

// Each offending commit with where it came from, then the advice that fits where they came from.
function landingRefusalSummary(refused: readonly RefusedLanding[]): string {
	const named = refused
		.map(
			({ commit, origin, path, status }) =>
				`${commit} (${originNames[origin]}) touches ${path} (${status})`,
		)
		.join(', ');
	const advice: string[] = [];
	if (refused.some(({ origin }) => origin === 'run-branch')) {
		advice.push(
			'drop the staged copy from each run-branch commit named, then merge the run branch by hand',
		);
	}
	const merge = refused.find(({ origin }) => origin !== 'run-branch');
	if (merge !== undefined) {
		advice.push(
			`the ${originNames[merge.origin]} commit was discarded with its scratch worktree, so merge the run branch by hand and keep the staged copy out of the merge`,
		);
	}
	return `staged_reference_landing_refused: merge-back refused commits that touch skill references aidd staged: ${named}. To land the work, ${advice.join('; and ')}.`;
}
