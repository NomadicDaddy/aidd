import type { StopReason } from 'aidd-shared/orchestrator/result';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { consolidationGuardMarker } from 'aidd-shared/runs/consolidation-guard-marker';

import type { RunAccumulator } from './types.ts';

import { consolidationViolated } from './consolidation-guard.ts';

// How a consolidation-guard violation ends a run. writeRunSummary is the one place every terminal
// path passes through, so it settles the exit code there, once, before anything acts on it.

/** Success and flailing both keep a run's work, so either would merge the rejected change: both
 * become the guard's own failure. Any other code (a timeout, an interruption, a provider error)
 * already discards the work and keeps its own diagnosis, with the guard's finding added beside
 * it in the summary. */
export function settleConsolidationOutcome(
	acc: RunAccumulator,
	exitCode: number,
	stopReason: StopReason,
): { exitCode: number; stopReason: StopReason } {
	if (!consolidationViolated(acc)) return { exitCode, stopReason };
	const keepsWork =
		exitCode === orchestratorExitCodes.success || exitCode === orchestratorExitCodes.flailing;
	if (!keepsWork) return { exitCode, stopReason };
	return { exitCode: orchestratorExitCodes.consolidationGuard, stopReason: 'exit_error' };
}

function evidenceNote(acc: RunAccumulator): string {
	const evidence = acc.consolidationGuard?.evidence;
	if (evidence === undefined) return 'start bytes could NOT be preserved (no write attempted)';
	if ('path' in evidence) return `start bytes preserved at ${evidence.path}`;
	return `start bytes could NOT be preserved (${evidence.failure})`;
}

/** Run-summary parts naming each violated finding by id and kind, never by its contents. */
export function consolidationGuardFindings(acc: RunAccumulator): string[] {
	const state = acc.consolidationGuard;
	if (state === undefined || state.violations.length === 0) return [];
	const named = state.violations
		.map((violation) => `${violation.directory} (${violation.kind})`)
		.join(', ');
	for (const violation of state.violations) {
		const { passes, sha256, status } = violation.start;
		console.error(
			`[consolidation-guard] ${violation.directory}: ${violation.kind}; at start ${status ?? 'no status'}, passes ${passes}, sha256 ${sha256}`,
		);
	}
	return [
		`${consolidationGuardMarker} this run removed, broke or completed ${state.violations.length} finding(s) that were not eligible to fold: ${named}; nothing was awarded, aidd did not auto-commit, and aidd restored nothing; ${agentCommitsNote(acc)}; ${evidenceNote(acc)}`,
	];
}

/** aidd never rewrites history, so any commit the agent made itself stays: name each one. */
function agentCommitsNote(acc: RunAccumulator): string {
	if (acc.commitsCreated.length === 0) return 'the run recorded no commits';
	const hashes = acc.commitsCreated.map((commit) => commit.hash.slice(0, 12)).join(', ');
	return `commits recorded during the run stay as made, for review: ${hashes}`;
}
