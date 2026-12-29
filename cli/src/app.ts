import { startMcpServer, startWebServer } from 'aidd-backend';
import { ArgsError, parseArgs } from 'aidd-shared/args/index';
import { createBackend } from 'aidd-shared/backends/factory';
import { resolveConfig, type ResolvedConfig } from 'aidd-shared/config';
import { modeToSurface, setAiCallLogDir } from 'aidd-shared/lib/aiCallLog';
import { createFeatureLeaseService } from 'aidd-shared/metadata/feature-leases';
import { runStopFilePath } from 'aidd-shared/metadata/paths';
import { resolveMilestone, UnknownMilestoneError } from 'aidd-shared/metadata/roadmap';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/exit-codes';
import { readAiddVersion, resolveAiddRunProvenance } from 'aidd-shared/run-provenance-resolve';
import { leavesProjectAlone } from 'aidd-shared/runs/isolation';
import { resolveRootDir } from 'aidd-shared/runtime';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { beginRunCheckout, type RunCheckout } from './checkout-lease.ts';
import { formatConfigMatrix } from './config-matrix.ts';
import { printHelp } from './help.ts';
import { ensureMetadata } from './metadata/init.ts';
import { extractAllIterations, extractLatestIteration } from './metadata/log-extract.ts';
import {
	initGitAndProtectStaged,
	scaffoldOptionsFor,
	scaffoldProjectAssets,
} from './metadata/scaffold.ts';
import { copySharedInputs } from './metadata/shared-inputs.ts';
import { buildActiveRunCommandArgs } from './orchestrator/active-run-command.ts';
import { resolveExternalRunContext } from './orchestrator/active-run-heartbeat-support.ts';
import { CliActiveRunHeartbeat } from './orchestrator/active-run-heartbeat.ts';
import { installCrashFinalizer } from './orchestrator/crash-finalizer.ts';
import { runOrchestrator } from './orchestrator/orchestrator.ts';
import { createRunAiSummarizer } from './orchestrator/run/ai-summary.ts';
import { createMergeResolver } from './orchestrator/run/merge-resolver.ts';
import {
	prepareWorktreeRun,
	rollbackWorktreeRun,
	worktreeOrchestratorDeps,
	worktreeRequest,
} from './orchestrator/run/worktree-run-setup.ts';
import { resolveRunPlan } from './plan/resolve.ts';
import { settleNamedRecord } from './preflight-record.ts';
import {
	applyInitialPhaseDetection,
	assertProjectForRun,
	clearStaleStopFile,
	clearUnclaimedProjectStopFile,
	handleStopSignal,
	installStopSignalHandler,
} from './preflight.ts';
import { applyProviderRest } from './provider-rest.ts';
import { runDriverForPlan } from './run-driver.ts';
import { claimPipelineSession } from './run-session.ts';
import { prepareSkillRun } from './skill-run.ts';

const rootDir = resolveRootDir(import.meta.url, 2);

export async function run(argv: string[]): Promise<number> {
	let checkout: RunCheckout | undefined;
	try {
		const args = parseArgs(argv);
		if (args.help) {
			printHelp();
			return 0;
		}
		if (args.version) {
			console.log(`aidd v${(await readAiddVersion(rootDir)) ?? 'unknown'}`);
			return 0;
		}
		let config = await resolveConfig(args, {
			applyCliOverrides: !args.configMatrix,
			baseDir: rootDir,
		});
		if (args.configMatrix) {
			console.log(formatConfigMatrix(config));
			return 0;
		}
		setAiCallLogDir(resolve(rootDir, 'logs'));
		if (args.webMode) {
			return await startWebServer(config, { rootDir });
		}
		if (args.mcpMode) {
			return await startMcpServer(config, { rootDir });
		}
		const rested = await applyProviderRest(args, config, rootDir);
		if ('exitCode' in rested) return rested.exitCode;
		config = rested.config;
		const preparedSkill = await prepareSkillRun(args, config, rootDir);
		await assertProjectForRun(args);

		const plan = resolveRunPlan(args, config);
		if (rested.substitution !== undefined) plan.backendSubstitution = rested.substitution;
		const runDriver = runDriverForPlan(plan, preparedSkill?.driver);
		if (runDriver !== undefined) plan.driver = runDriver;
		claimPipelineSession(plan);
		const aiddProvenance = await resolveAiddRunProvenance(rootDir);
		if (await handleStopSignal(args, config.projectDir, plan.stopPolicy.stopFile)) return 0;
		if (plan.outputPolicy.extractStructured) {
			const latest = await extractLatestIteration(plan.projectDir);
			console.log(JSON.stringify(latest ?? null, null, 2));
			return latest ? 0 : 1;
		}
		if (plan.outputPolicy.extractBatch) {
			const all = await extractAllIterations(plan.projectDir);
			console.log(JSON.stringify(all, null, 2));
			return 0;
		}
		const external = resolveExternalRunContext();
		const store = new FileAiddStore(plan.projectDir);
		// Before anything is named, taken or written, so a refused run leaves the project as it was.
		const refusal = await settleNamedRecord(plan, store, external.runId !== undefined);
		if (refusal !== undefined) {
			console.log(refusal);
			return orchestratorExitCodes.success;
		}
		const start = await beginRunCheckout(plan, leavesProjectAlone(args), external.runId);
		checkout = start;
		// A validate run must not change the project's git state (BEH-006): rootDir installs the history
		// guard, which staged .githooks and set core.hooksPath in a repo only being checked (2026-09-30).
		await ensureMetadata(
			plan.projectDir,
			plan.mode === 'validate' || plan.mode === 'audit' ? undefined : rootDir,
			plan.writeAllowlist,
		);
		await applyInitialPhaseDetection(plan);
		if (plan.prompt.milestone && plan.scope.milestone) {
			try {
				const roadmap = await store.readRoadmap();
				const resolution = resolveMilestone(roadmap, plan.scope.milestone);
				plan.prompt.milestone.featureDirectories = resolution.featureDirectories;
				console.log(
					`Milestone '${resolution.milestone}': ${resolution.featureDirectories.length} features from roadmap.json`,
				);
			} catch (err) {
				if (err instanceof UnknownMilestoneError) {
					console.error(`Error: Unknown milestone: '${err.milestone}'`);
					console.error('Available milestones in roadmap.json:');
					for (const entry of err.available) {
						console.error(
							`  - ${entry.name}${entry.description ? ` (${entry.description})` : ''}`,
						);
					}
					return 2;
				}
				const message = err instanceof Error ? err.message : String(err);
				console.error(`Error: --milestone requires .aidd/roadmap.json (${message})`);
				return 2;
			}
		}
		// Validate / check-only runs (--check-features, --check-artifacts, --validate) only read
		// records (BEH-006), so they skip all of this and stay safe on a live checkout.
		let stagedReferences: Awaited<ReturnType<typeof scaffoldProjectAssets>>;
		if (plan.mode !== 'validate') {
			const setupPlan = plan.mode === 'audit' ? { ...plan, writeAllowlist: ['.aidd'] } : plan;
			stagedReferences = await scaffoldProjectAssets(
				setupPlan,
				rootDir,
				scaffoldOptionsFor(config, preparedSkill?.contracts),
			);
			stagedReferences = await initGitAndProtectStaged(plan, stagedReferences);
			await copySharedInputs(setupPlan, config, stagedReferences);
		}
		await clearUnclaimedProjectStopFile(plan.projectDir, plan.stopPolicy.stopFile);
		installStopSignalHandler(plan.stopPolicy.stopFile);
		const backend = createBackend(plan.backend, modeToSurface(plan.mode));
		const externalSource = external.source;
		const externalLogPath = external.logPath;
		let cliLogPath: string | undefined;
		const webDataDir = config.web.dataDir;
		if (externalLogPath) {
			cliLogPath = externalLogPath;
			await mkdir(dirname(cliLogPath), { recursive: true });
		} else if (webDataDir) {
			const runLogId = `run_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
			cliLogPath = join(webDataDir, 'run-logs', `${runLogId}.log`);
			await mkdir(dirname(cliLogPath), { recursive: true });
		}
		const heartbeat = await CliActiveRunHeartbeat.start(plan, {
			aiddProvenance,
			commandArgs: buildActiveRunCommandArgs(plan, argv),
			...(external.initiator ? { externalInitiator: external.initiator } : {}),
			externalRunId: start.runId,
			...(externalSource ? { externalSource } : {}),
			logPath: cliLogPath ?? null,
			...(webDataDir ? { webDataDir } : {}),
		});
		// A hard death (unhandled rejection / uncaught exception) skips the finally below
		// because Bun exits without unwinding suspended async frames; without this the run's
		// records freeze mid-flight and the web reaps it as heartbeat_stale with no ledger
		// entry, even when the backend finished its work.
		// Worktree runs: a hard death ALSO skips worktree finalization AND the catch-path
		// rollback below. Coding iteration evidence can be lost when the orphan sweeper removes
		// the checkout; audit evidence is already canonical. The crash finalizer still writes a
		// failed canonical ledger line via the heartbeat fallback, and the sweeper reaps the
		// leftover checkout and branch. Any
		// crash-scoped resource with cross-run effects (e.g. feature leases) must therefore be
		// released by that sweep, never by in-process cleanup alone.
		if (heartbeat) installCrashFinalizer(heartbeat);
		// A UUID, not Date.now(): two runs started in the same millisecond must not share a runId,
		// which feature-lease reentrancy and release match on (with the pid).
		const runId = heartbeat?.id ?? start.runId;
		plan.stopPolicy.stopFile = runStopFilePath(plan.projectDir, runId);
		// Not cleared here: named for this run alone, so if it exists it is a request to stop this
		// run made while it was starting, and the pre-run check honours it.
		// Cross-run feature leases (coding runs, worktree AND live-tree): concurrent runs against
		// one project coordinate selection through exclusive lease files under git's common dir,
		// so two runs can never claim the same feature. Rooted at the CANONICAL projectDir — the
		// common dir is shared by every linked worktree either way. In-process release happens in
		// writeRunSummary (all terminal outcomes) and in the catch below; hard deaths reap via web.
		const featureLeases =
			plan.mode === 'coding'
				? createFeatureLeaseService({
						pid: process.pid,
						projectDir: plan.projectDir,
						runId,
					})
				: undefined;
		let worktreeRun: Awaited<ReturnType<typeof prepareWorktreeRun>> = null;
		try {
			// Worktree isolation: when requested (and the project has a committed HEAD), the run
			// executes in a throwaway git worktree on branch aidd/run-<id>, seeded with the
			// canonical `.aidd` metadata so the run store sees the real project; the completion
			// gate reads the worktree. Coding uses a worktree store; audits persist canonically. It runs
			// in this try: plan.worktree is recorded before seeding, so a seeding failure rolls the
			// worktree back in the catch and disposes the heartbeat in the finally.
			worktreeRun = await prepareWorktreeRun({
				launcherManaged: external.runId !== undefined,
				plan,
				...worktreeRequest(args),
				runId,
				...(webDataDir ? { webDataDir } : {}),
			});
			// Setup is done: a coding worktree run gives the project's checkout back until it finishes.
			await start.afterWorktreeSetup(plan);
			// Audit results are accepted and persisted by the runtime, never copied back from
			// agent-written metadata. The agent still reads the seeded disposable checkout.
			const runStore =
				plan.worktree && plan.mode !== 'audit'
					? new FileAiddStore(plan.worktree.dir)
					: store;
			const scoringRoots = resolveScoringRoots(config);
			const aiSummarizer = createRunAiSummarizer(config, rootDir);
			const resolveConflict = createMergeResolver({
				backend,
				reasoningEffort: plan.reasoningEffort,
				simulation: plan.simulation,
			});
			const code = await runOrchestrator(plan, {
				aiddProvenance,
				...(aiSummarizer ? { aiSummarizer } : {}),
				backend,
				...(stagedReferences ? { stagedReferences } : {}),
				dataDir: config.web.dataDir,
				...(featureLeases ? { featureLeases } : {}),
				...(worktreeRun
					? worktreeOrchestratorDeps(
							plan,
							worktreeRun,
							store,
							resolveConflict,
							start.retake,
						)
					: {}),
				rootDir,
				source: externalSource ?? 'cli',
				store: runStore,
				...(heartbeat ? { observer: heartbeat.observer, runId: heartbeat.id } : {}),
				...(scoringRoots.length > 0 ? { scoringRoots } : {}),
			});
			return code;
		} catch (err) {
			// A thrown failure never reached merge-back: preserve evidence, discard the worktree,
			// release the run's leases (writeRunSummary never ran), rethrow to the outer handler.
			await rollbackWorktreeRun(plan, start.retake, worktreeRun);
			await featureLeases?.releaseAll();
			throw err;
		} finally {
			await heartbeat?.dispose();
			await clearStaleStopFile(plan.projectDir, plan.stopPolicy.stopFile);
		}
	} catch (err) {
		if (err instanceof ArgsError) {
			console.error(`Error: ${err.message}`);
			return 2;
		}
		const message = err instanceof Error ? err.message : String(err);
		console.error(`Error: ${message}`);
		return 1;
	} finally {
		// Every return and throw; after a hard death the next contender clears the claim.
		await checkout?.release();
	}
}

function resolveScoringRoots(config: ResolvedConfig): string[] {
	const roots = new Set<string>();
	if (config.applicationsRoot) roots.add(config.applicationsRoot);
	for (const root of config.web.allowedRoots) roots.add(root);
	return [...roots];
}
