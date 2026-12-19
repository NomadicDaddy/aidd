import type { Feature } from 'aidd-shared/metadata/features';
import type { StopReason } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import { awaitingAcceptanceInstead } from 'aidd-shared/metadata/features';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { runRepoDir } from 'aidd-shared/plan/types';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { RunEvidence } from './dirty-source-attribution.ts';
import type { RunCloseEvidence } from './run-close-evidence.ts';
import type { OrchestratorDeps, RunAccumulator } from './types.ts';

import { runTouchedPath } from './dirty-source-attribution.ts';
import { gitCommitPathChanges } from './git-file-changes.ts';
import { filterRunAttributedCommits } from './git.ts';

/** Outcomes that keep a run's accepted completions. A stop, error, park or guard stop does not. */
const closingStopReasons: ReadonlySet<StopReason> = new Set<StopReason>([
	'completed',
	'max_iterations',
	'no_work',
	'wall_clock_budget',
]);

function closesRun(stopReason: StopReason, exitCode: number): boolean {
	return exitCode === orchestratorExitCodes.success && closingStopReasons.has(stopReason);
}

interface PathCheck {
	checkoutDir: string;
	inWorktree: boolean;
	touched: RunEvidence;
}

/** Whether a committed path is the run's to file. A run worktree is private, so every path its
 * attributed commits changed is the run's, a build step's output included. In a shared checkout
 * the path needs evidence: a recorded write (a tool call or the backend's closing `filesModified`)
 * or an exact mention in a recorded command, so a concurrent commit to a path the run never
 * recorded or named stays out. That is path evidence, not proof of authorship. */
function runOwnsPath(check: PathCheck, path: string): boolean {
	if (path.startsWith('.aidd/')) return false;
	if (check.inWorktree) return true;
	return runTouchedPath(check.touched, check.checkoutDir, path);
}

/** What a feature's attributed commits changed that the run owns. `filed` excludes deletions;
 * `literal` also holds them, as git's proof that an exact string is a path, not a pattern. */
interface CommittedPaths {
	filed: Set<string>;
	literal: Set<string>;
}

/** A commit is only ever attributed to a project that is its repository's root (`readGitHead`),
 * so git's paths are already project-relative, in place and in a run worktree. */
async function featurePaths(
	plan: RunPlan,
	acc: RunAccumulator,
	evidence: RunCloseEvidence,
	featureId: string,
): Promise<CommittedPaths> {
	const checkoutDir = runRepoDir(plan);
	const hashes = new Set(evidence.featureCommits.get(featureId) ?? []);
	const attributed = await filterRunAttributedCommits(
		checkoutDir,
		acc.commitsCreated.filter((commit) => hashes.has(commit.hash)),
		new Set([...acc.selectedFeatures, ...acc.completedFeatures]),
		acc.forcedAttributionCommits,
	);
	const check: PathCheck = {
		checkoutDir,
		inWorktree: plan.worktree !== undefined,
		touched: { commandsRun: acc.commandsRun, runRecordedPaths: evidence.reportedPaths },
	};
	const committed: CommittedPaths = { filed: new Set(), literal: new Set() };
	for (const commit of attributed) {
		for (const { path, status } of await gitCommitPathChanges(checkoutDir, commit.hash)) {
			if (!runOwnsPath(check, path)) continue;
			committed.literal.add(path);
			if (!status.startsWith('D')) committed.filed.add(path);
		}
	}
	return committed;
}

/** A listed pattern with no exact git-path evidence is kept as written; any other entry, a
 * committed path included, is kept only if it exists. */
function stillNamesFiles(
	entry: string,
	literal: ReadonlySet<string>,
	checkoutDir: string,
): boolean {
	if (entry.trim() === '') return false;
	if (!literal.has(entry) && /[*?[\]{}]/.test(entry)) return true;
	return existsSync(join(checkoutDir, entry));
}

function withAffectedFiles(
	feature: Feature,
	committed: CommittedPaths,
	checkoutDir: string,
): Feature {
	const existing = Array.isArray(feature.affectedFiles)
		? feature.affectedFiles.filter((path): path is string => typeof path === 'string')
		: [];
	const union = [...new Set([...existing, ...committed.filed])]
		.filter((entry) => stillNamesFiles(entry, committed.literal, checkoutDir))
		.sort();
	const { affectedFiles: _previous, ...rest } = feature;
	return union.length > 0 ? { ...rest, affectedFiles: union } : rest;
}

/** Stamp one accepted record, if it still reads completed and passing. Returns whether it now
 * carries a file list, or undefined when it was left alone. A completion of a record that
 * still owes its acceptance is written back as awaiting it instead (Morticia #108115). */
async function stampFeature(input: {
	acc: RunAccumulator;
	deps: Pick<OrchestratorDeps, 'store'>;
	evidence: RunCloseEvidence;
	featureId: string;
	plan: RunPlan;
	stampedAt: string;
}): Promise<'filed' | 'unfiled' | undefined> {
	const { acc, deps, evidence, featureId, plan, stampedAt } = input;
	const feature = await deps.store.readFeature(featureId).catch(() => undefined);
	if (feature?.status !== 'completed' || feature.passes !== true) return undefined;
	const owed = awaitingAcceptanceInstead(feature);
	if (owed !== undefined) {
		await deps.store.writeFeature({ ...owed, updatedAt: stampedAt });
		return undefined;
	}
	const committed = await featurePaths(plan, acc, evidence, featureId);
	const filed = withAffectedFiles(feature, committed, runRepoDir(plan));
	await deps.store.writeFeature({ ...filed, completedAt: stampedAt, updatedAt: stampedAt });
	return filed.affectedFiles ? 'filed' : 'unfiled';
}

/** In a worktree run the stamp is staged in the run's store, and only a successful merge and
 * metadata write-back publish it, so the summary says staged there and never claims canonical. */
function runCloseSummary(
	plan: RunPlan,
	stampedAt: string,
	filed: string[],
	unfiled: string[],
): string {
	const parts = [
		plan.worktree === undefined
			? `run close: aidd set completedAt and updatedAt to ${stampedAt}`
			: `run close: aidd staged completedAt and updatedAt as ${stampedAt} in the run worktree, published to the canonical record only by a successful merge and metadata write-back`,
	];
	if (filed.length > 0) parts.push(`affectedFiles on ${filed.join(', ')}`);
	if (unfiled.length > 0) {
		parts.push(`no attributable files, affectedFiles left unset on ${unfiled.join(', ')}`);
	}
	return parts.join('; ');
}

/** Date and file the records this run's accepted completions finished, at the run's effective
 * successful outcome only. aidd's own clock sets `completedAt` and `updatedAt`, so an agent's
 * guessed or future value never stands; `affectedFiles` becomes the existing list plus the paths
 * the run's commits changed, minus any no longer in the run's checkout. Writes go through
 * `deps.store`: in a worktree run that is the run's checkout, published to canonical only by a
 * successful merge. Returns the summary line naming what was set, or undefined if nothing was. */
export async function stampRunClose(
	deps: Pick<OrchestratorDeps, 'store'>,
	plan: RunPlan,
	acc: RunAccumulator,
	stopReason: StopReason,
	exitCode: number,
): Promise<string | undefined> {
	const evidence = acc.runClose;
	if (evidence === undefined || evidence.accepted.size === 0) return undefined;
	if (!closesRun(stopReason, exitCode)) return undefined;
	const stampedAt = new Date().toISOString();
	const outcomes: Record<'filed' | 'unfiled', string[]> = { filed: [], unfiled: [] };
	for (const featureId of [...evidence.accepted].sort()) {
		const outcome = await stampFeature({ acc, deps, evidence, featureId, plan, stampedAt });
		if (outcome !== undefined) outcomes[outcome].push(featureId);
	}
	if (outcomes.filed.length + outcomes.unfiled.length === 0) return undefined;
	return runCloseSummary(plan, stampedAt, outcomes.filed, outcomes.unfiled);
}
