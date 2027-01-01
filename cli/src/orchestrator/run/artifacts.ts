import type { StopReason } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { runRepoDir } from 'aidd-shared/plan/types';
import { fileChangePathLimit } from 'aidd-shared/runs/file-changes';
import { unattributedSourceMarker, uncommittedSourceMarker } from 'aidd-shared/runs/outcome';
import { preExistingChangedMarker } from 'aidd-shared/runs/outcome-preexisting';

import { cleanIterationLogs } from '../../metadata/log-cleaner.ts';
import { pipelineSessionWarnings } from '../../run-session.ts';
import { liveAuditWarnings } from './audit-worktree.ts';
import { consolidationGuardLedgerFields } from './consolidation-guard-outcome.ts';
import { classifyResidualDirtySourcePaths } from './dirty-source-attribution.ts';
import { returnGateParkedRecords } from './gate-park-return.ts';
import {
	filterRunAttributedCommits,
	gitCommitsDiffStat,
	gitDirtySourcePaths,
	gitUntrackedFeatureDirectories,
	gitWorktreeClean,
} from './git.ts';
import { commitOwnedMetadata } from './metadata-commit.ts';
import { reconcileRunMetadata } from './metadata-reconcile.ts';
import { noCommitNotes, splitLeftDocuments } from './no-commit-contract.ts';
import { preExistingChangeSummary } from './pre-existing-paths.ts';
import { stampRunClose } from './run-close-stamp.ts';
import { earlierParkedParts, runEndGuardFindings } from './run-end-guard-findings.ts';
import { checkRunGuards, settleRunGuardOutcomes } from './run-guards.ts';
import { stagedReferenceLedgerFields } from './staged-reference-guard.ts';
import { type OrchestratorDeps, type RunAccumulator, runRuntimeFields } from './types.ts';
import { settleWorktreeOutcome } from './worktree-ledger.ts';

// Iteration-level artifact writers live in ./iteration-artifacts.ts; this module owns the
// run-level summary (ledger line + terminal observer payload). Re-exported so existing
// importers of the artifact surface keep one entry point.
export { buildIterationStructured, writeStartedIterationArtifact } from './iteration-artifacts.ts';

export async function writeRunSummary(
	deps: OrchestratorDeps,
	plan: RunPlan,
	acc: RunAccumulator,
	requestedStopReason: StopReason,
	requestedExitCode: number,
	finalSummary: string,
): Promise<number> {
	const endedAtMs = Date.now();
	const guardStopped = await checkRunGuards(acc, plan, deps);
	const { exitCode: finalExitCode, stopReason } = settleRunGuardOutcomes(
		acc,
		requestedExitCode,
		requestedStopReason,
	);
	// Metadata reconciliation goes first so everything below — dirty-source accounting, the AI
	// summary, the worktree merge — observes the reconciled `.aidd`, and so a worktree run's
	// propagated records ride back to the canonical store; after a guard stop it only reports.
	const reconcileNote = await reconcileRunMetadata(deps, acc, plan, guardStopped);
	// Run-end dirty-source accounting first excludes paths dirty at run start, then attributes
	// new residue only when the run recorded the path in a file-change event or shell command.
	// Concurrent operator edits remain observable without being claimed by or downgrading the run.
	let residualDirtySourceFiles: string[] = [];
	let leftDocuments: string[] = [];
	let unattributedDirtySourceFiles: string[] = [];
	const dirtyBaseline = acc.dirtySourcePathsAtStart;
	if (dirtyBaseline !== undefined) {
		const dirtyNow = await gitDirtySourcePaths(runRepoDir(plan));
		const classification = classifyResidualDirtySourcePaths({
			commandsRun: acc.commandsRun,
			dirtyNow: dirtyNow ?? [],
			dirtySourcePathsAtStart: dirtyBaseline,
			projectDir: runRepoDir(plan),
			runRecordedPaths: new Set([...acc.filesCreated, ...acc.filesEdited]),
		});
		({ documents: leftDocuments, source: residualDirtySourceFiles } = splitLeftDocuments(
			plan,
			classification.attributed,
		));
		unattributedDirtySourceFiles = classification.unattributed;
	}
	// The write guard's concurrent changes include commits, which run-end status cannot see.
	const concurrent = [...(acc.concurrentAllowlistChanges ?? [])];
	unattributedDirtySourceFiles = [...new Set([...unattributedDirtySourceFiles, ...concurrent])];
	await returnGateParkedRecords(deps, plan, acc, finalExitCode, residualDirtySourceFiles);
	// Before the metadata commit, so a tracked .aidd commits the stamp; a guard stop exits non-zero.
	const runCloseNote = await stampRunClose(deps, plan, acc, stopReason, finalExitCode);
	// After reconciliation, so one commit carries every record the run wrote once the agent had
	// stopped. A read-only directive is exempt: it promised to change nothing, and a commit of its
	// own would break that promise even over metadata. A guard-stopped run's records stay unstaged.
	const metadataCommit =
		plan.mode === 'audit' || plan.prompt.customDirectiveReadonly || guardStopped
			? undefined
			: await commitOwnedMetadata(runRepoDir(plan), acc.dirtyMetadataAtStart);
	const runEndSummaryParts = [finalSummary, ...earlierParkedParts(acc, finalSummary)];
	runEndSummaryParts.push(...liveAuditWarnings(plan), ...pipelineSessionWarnings(plan));
	if (reconcileNote !== null) runEndSummaryParts.push(reconcileNote);
	if (runCloseNote !== undefined) runEndSummaryParts.push(runCloseNote);
	for (const warning of deps.featureLeases?.warnings() ?? []) runEndSummaryParts.push(warning);
	if (metadataCommit?.kind === 'committed') {
		runEndSummaryParts.push(
			`committed ${metadataCommit.paths.length} aidd metadata record(s) written after the run's own commits (${metadataCommit.hash.slice(0, 10)})`,
		);
	} else if (metadataCommit?.kind === 'held') {
		runEndSummaryParts.push(
			`left ${metadataCommit.paths.length} aidd metadata record(s) uncommitted: ${metadataCommit.staged.length} other file(s) were already staged, and committing would have carried them too`,
		);
	} else if (metadataCommit?.kind === 'failed') {
		const { detail, paths, stillStaged } = metadataCommit;
		runEndSummaryParts.push(
			stillStaged.length === 0
				? `could not commit ${paths.length} aidd metadata record(s), left uncommitted and unstaged: ${detail}`
				: `could not commit ${paths.length} aidd metadata record(s), and ${stillStaged.length} could not be unstaged either; the next commit will include them unless they are unstaged by hand (${stillStaged.join(', ')}): ${detail}`,
		);
	}
	if (residualDirtySourceFiles.length > 0) {
		runEndSummaryParts.push(
			`${uncommittedSourceMarker} this run left ${residualDirtySourceFiles.length} source file(s) uncommitted at run end`,
		);
	}
	if (unattributedDirtySourceFiles.length > 0) {
		runEndSummaryParts.push(
			`${unattributedSourceMarker} ${unattributedDirtySourceFiles.length} source file(s) changed in the worktree during this run but were not attributable to it`,
		);
	}
	const preExistingSummary = preExistingChangeSummary(acc, plan);
	if (preExistingSummary !== undefined) runEndSummaryParts.push(preExistingSummary);
	// Every terminal path funnels through here, which is the point (see runEndGuardFindings).
	runEndSummaryParts.push(...runEndGuardFindings(acc));
	const leadNotes = noCommitNotes(plan, acc, leftDocuments);
	runEndSummaryParts.push(...leadNotes);
	const summaryWithRunEndChecks = runEndSummaryParts.join('; ');
	if (residualDirtySourceFiles.length > 0) {
		// A worktree run's files go with its checkout: teardown keeps them on a ref first, and the
		// worktree line after this one names it (or says why the checkout stayed).
		const next = plan.worktree
			? 'teardown keeps them on refs/aidd/kept/ before it removes the worktree'
			: 'review and commit or discard them';
		console.warn(
			`[orchestrator] this run left ${residualDirtySourceFiles.length} source file(s) uncommitted at run end: ${residualDirtySourceFiles.join(', ')} — ${next}.`,
		);
	}
	if (unattributedDirtySourceFiles.length > 0) {
		console.warn(
			`[orchestrator] ${unattributedDirtySourceFiles.length} source file(s) changed in the worktree during this run but were not attributable to it: ${unattributedDirtySourceFiles.join(', ')}.`,
		);
	}
	// One AI summary feeds both the runs.jsonl entry and the terminal heartbeat (onFinalSummary);
	// the iteration-count guard below keeps zero-iteration runs from invoking the summarizer.
	const attributedFeatures = new Set<string>([...acc.selectedFeatures, ...acc.completedFeatures]);
	const attributedCommits = await filterRunAttributedCommits(
		runRepoDir(plan),
		acc.commitsCreated,
		attributedFeatures,
		acc.forcedAttributionCommits,
	);
	let aiSummary: null | string = null;
	if (deps.aiSummarizer && acc.runTotals.iterations > 0) {
		try {
			// The summary describes the commits the ledger attributes to this run, never every
			// commit that landed in the repository while it ran (a concurrent session's included).
			aiSummary = await deps.aiSummarizer({
				acc,
				commits: attributedCommits,
				exitCode: finalExitCode,
				plan,
				stopReason,
				summary: summaryWithRunEndChecks,
			});
		} catch {
			// Fail-soft: any error from the summarizer (including config errors
			// and provider failures) resolves to null without affecting the run.
			aiSummary = null;
		}
	}
	const residualUntrackedFeatureDirs = await gitUntrackedFeatureDirectories(runRepoDir(plan));
	const artifactWarnings = [
		...(residualUntrackedFeatureDirs.length > 0 ? ['untracked_feature_directories'] : []),
		...(residualDirtySourceFiles.length > 0 ? ['residual_dirty_source_files'] : []),
		...(unattributedDirtySourceFiles.length > 0 ? ['unattributed_dirty_source_files'] : []),
		...(preExistingSummary?.includes(preExistingChangedMarker)
			? ['preexisting_paths_changed']
			: []),
	];
	// Line-level ground truth for what the run changed, persisted so the web layer can chart
	// output over time without re-walking git. Null (not zeros) when there are no attributed
	// commits or git fails, so downstream consumers can tell "no commits" from "tiny change".
	const diffStat =
		attributedCommits.length > 0
			? await gitCommitsDiffStat(
					runRepoDir(plan),
					attributedCommits.map((commit) => commit.hash),
				).catch(() => null)
			: null;
	const filesCreated = [...acc.filesCreated].slice(0, fileChangePathLimit);
	const filesEdited = [...acc.filesEdited].slice(0, fileChangePathLimit);
	const fileChangePathsTruncated =
		acc.filesCreated.size > fileChangePathLimit || acc.filesEdited.size > fileChangePathLimit;
	// runLedgerDirty flags REAL project dirt only. The harness's own .aidd artifacts are written on
	// every run and never committed; counting them made this true on 100% of runs, so noise.
	const runLedgerDirty = !(await gitWorktreeClean(runRepoDir(plan), {
		excludeAiddMetadata: true,
	}));
	// Worktree finalization (worktree-ledger.ts) runs after the run-end git accounting above, which
	// must read the worktree before it can be removed, and before the ledger append and terminal
	// heartbeat below, so both record the run's effective outcome, never the pre-merge success.
	const worktreeOutcome = await settleWorktreeOutcome(plan, acc, deps, {
		exitCode: finalExitCode,
		stopReason,
		summary: summaryWithRunEndChecks,
	});
	const {
		checkoutUnheld,
		exitCode: effectiveExitCode,
		stopReason: effectiveStopReason,
		summary: effectiveSummary,
		worktreeMergeStatus,
	} = worktreeOutcome;
	// The finish notice reads the AI summary first, and it was written before finalization.
	const endNotes = [worktreeOutcome.metadataNote, ...leadNotes].filter(
		(note) => note !== undefined,
	);
	const endAiSummary = aiSummary === null ? null : [aiSummary, ...endNotes].join(' ');
	// One canonical ledger line per run (a worktree store dies with its checkout). The one write a
	// run makes without the checkout lease, when it parked unheld: a single whole-line append that
	// concurrent appenders can't tear (run-ledger-concurrent-append.test.ts), never index or source.
	await (deps.ledgerStore ?? deps.store).appendRunSummary({
		...(deps.aiddProvenance ?? {
			aiddDirty: null,
			aiddRevision: null,
			aiddVersion: null,
		}),
		aiSummary: endAiSummary,
		durationMs: endedAtMs - acc.runStartedAtMs,
		endedAt: new Date(endedAtMs).toISOString(),
		runId: acc.runId,
		startedAt: acc.runStartedAt,
		...runRuntimeFields(plan),
		...(plan.mode === 'audit' ? { auditFindings: acc.auditFindings } : {}),
		backendExitCode: acc.lastBackendExitCode ?? null,
		commitsCreated: attributedCommits,
		completedFeatures: [...acc.completedFeatures],
		diffStat,
		exitCode: effectiveExitCode,
		fileChangePathsTruncated,
		filesCreated,
		filesEdited,
		runLedgerDirty,
		scopeOverrun: acc.scopeOverrun,
		selectedFeatures: [...acc.selectedFeatures],
		source: deps.source ?? 'cli',
		stopReason: effectiveStopReason,
		summary: effectiveSummary,
		...consolidationGuardLedgerFields(acc),
		...stagedReferenceLedgerFields(acc),
		...(acc.concurrentCommits?.length ? { concurrentCommits: acc.concurrentCommits } : {}),
		...worktreeOutcome.ledgerFields,
		...(artifactWarnings.length > 0 ? { artifactWarnings } : {}),
		...(residualUntrackedFeatureDirs.length > 0 ? { residualUntrackedFeatureDirs } : {}),
		...(residualDirtySourceFiles.length > 0 ? { residualDirtySourceFiles } : {}),
		...(unattributedDirtySourceFiles.length > 0 ? { unattributedDirtySourceFiles } : {}),
		...(preExistingSummary !== undefined
			? { preExistingPathsChanged: acc.preExistingPathWatch?.changes }
			: {}),
		toolBreakdown: acc.toolBreakdownTotals,
		totals: acc.runTotals,
	});
	// .aidd/runs.jsonl is never committed: unreviewed run metadata, ignored in every profile.
	// Cleaning rewrites the canonical iterations dir, so never without the checkout lease.
	if (!plan.outputPolicy.noClean && !checkoutUnheld) {
		await cleanIterationLogs(metadataPath(plan.projectDir, 'iterations')).catch(() => {});
	}
	// Release the run's cross-run feature leases last: every terminal outcome (completion,
	// failure, no-work, parked merge — finalizeWorktree already ran above) funnels through this
	// function, so leases are dropped exactly when the run stops being live. A hard process
	// death never reaches here; the web orphan reap deletes those leases by dead run id.
	await deps.featureLeases?.releaseAll();
	await deps.observer?.onFinalSummary?.({
		aiSummary: endAiSummary,
		backendExitCode: acc.lastBackendExitCode ?? null,
		commitsCreated: attributedCommits,
		completedFeatures: [...acc.completedFeatures],
		diffStat,
		driverId: plan.driver?.driverId ?? null,
		driverKind: plan.driver?.driverKind ?? null,
		driverSha256: plan.driver?.driverSha256 ?? null,
		errorMessage: effectiveStopReason === 'exit_error' ? acc.backendFailure : undefined,
		exitCode: effectiveExitCode,
		fileChangePathsTruncated,
		filesCreated,
		filesEdited,
		runId: acc.runId,
		runLedgerDirty,
		scopeOverrun: acc.scopeOverrun,
		selectedFeatures: [...acc.selectedFeatures],
		stopReason: effectiveStopReason,
		summary: effectiveSummary,
		totals: { ...acc.runTotals },
		...(worktreeMergeStatus === undefined ? {} : { worktreeMergeStatus }),
	});
	return effectiveExitCode;
}
