import type { ResolvedConfig, ResolvedWebConfig } from 'aidd-shared/config';
import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import { launcherColumns } from 'aidd-shared/contracts/launcher';
import { type CliActiveRunSource, type RunInitiator } from 'aidd-shared/metadata/active-runs';
import { resolveAiddRunProvenance } from 'aidd-shared/run-provenance-resolve';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { DbCommands } from '../../db/commands.ts';
import type { RunContinuationReason, RunLaunchRequest } from '../../types.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';
import type { TargetAppLease } from '../appLauncher/targetAppLease.ts';
import type { TelemetryService } from '../telemetryService.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { type runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { canonicalProjectPath } from '../../paths.ts';
import { recordDataMovement } from '../dataMovementTrace.ts';
import { HttpError } from '../errors.ts';
import { buildLaunchCommand } from '../runLauncher.ts';
import {
	scheduledNoProjectDirFor,
	scheduledNoProjectWorkspaceRoot,
} from '../scheduled/noProjectDir.ts';
import { ensureDirectorRepository } from '../scheduled/noProjectRepository.ts';
import { admitQueuedRuns } from './admission.ts';
import { type HeartbeatWatcher } from './heartbeatWatcher.ts';
import { resolveLaunchConfig } from './launchConfig.ts';
import { launchesInWorktree, type RunHold } from './launchHold.ts';
import { failLaunch, releaseRunSlot } from './launchReservation.ts';
import { resolveLaunchRest, withoutLaunchTarget } from './launchRest.ts';
import { guardPendingProjectStop } from './launchStopGuard.ts';
import { refuseUnbuildableRun } from './namedRecord.ts';
import { getRun } from './queries.ts';
import { type RunTailWatcher } from './tailWatcher.ts';
import { canonicalRunProjectName } from './types.ts';

export interface LaunchContext {
	commands: DbCommands;
	config: { web: ResolvedWebConfig } & ResolvedConfig;
	db: WebDatabase;
	heartbeatWatchers: Map<string, HeartbeatWatcher>;
	hub: WebSocketHub;
	isDisposed: () => boolean;
	onProjectChanged?: (projectPath: string) => void;
	onRunContinuation?: (runId: string, reason: RunContinuationReason) => void;
	resolveProjectPath(path: string): Promise<string>;
	rootDir: string;
	tailWatchers: Map<string, RunTailWatcher>;
	/** Brings a down app up for a run that verifies against it; absent in tests and CLI paths. */
	targetAppLease?: TargetAppLease;
	telemetry: TelemetryService;
}

export interface LaunchRunOptions {
	/**
	 * Who chose `backend` on this request. 'person' means somebody picked it in a launch dialog
	 * for this very run, so a resting backend refuses and they choose again. 'standing', the
	 * default, covers every launch whose backend comes from configuration or a larger flow
	 * (recipes, schedules, the Director, audits, project creation): a resting backend is
	 * substituted and the substitution recorded, because there is nobody to ask, and a refusal
	 * halfway through such a flow would leave it partly done. Defaulting to 'standing' is the safe
	 * side: a surface that forgets to say 'person' substitutes visibly instead of refusing.
	 */
	backendChoice?: 'person' | 'standing';
	/** The run keeps its commits on a branch for review (launchHold.ts). */
	hold?: RunHold | undefined;
	/**
	 * Required, with no default, on purpose. Every other launch option is optional and a wrong
	 * guess is visible; a defaulted initiator would be silently wrong, and the failure mode it
	 * guards against is precisely a new automatic launch path inheriting 'operator' and
	 * disappearing into the run history as work somebody asked for. Making it required means the
	 * compiler asks the question at each new call site instead.
	 */
	initiator: RunInitiator;
	/**
	 * Who launched the run: a caller's label from the launch route, or one aidd derived from what
	 * started it (remediation-20261219-run-launches-record-no-launcher). Required for the same
	 * reason as `initiator`: a new launch path has to say, not inherit a guess.
	 */
	launcher: RunLauncher;
	scheduledTaskExecutionId?: string;
	source?: CliActiveRunSource;
}

function createRunId(): string {
	return `run_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
}

async function removeRejectedRunTranscript(logPath: string, runId: string): Promise<void> {
	try {
		await rm(logPath, { force: true });
	} catch (err) {
		// Preserve the launch error clients need while leaving an actionable cleanup signal.
		webLogger.warn({ err, logPath, runId }, 'Failed to remove rejected Run transcript');
	}
}

export async function launchRun(
	ctx: LaunchContext,
	input: RunLaunchRequest,
	options: LaunchRunOptions,
): Promise<typeof runs.$inferSelect> {
	// Director cycles are fleet-wide and do not operate on a single project. They run in a
	// controlled cwd under web.dataDir (data/director, supplied by beginCycle). That directory is
	// not a project, and it lies outside every configured root whenever web.allowedRoots leaves out
	// aidd's own tree, so skip resolveProjectPath. A run the scheduler started for an occurrence
	// with no project, or a step of such a session, works in aidd's no-project directory, decided
	// from the server-set execution id alone (scheduled/noProjectDir.ts). Every other run resolves
	// and validates the project directory it names.
	// Canonical so the row, the heartbeat watcher key, and the per-project ceiling all see the
	// one spelling a CLI-adopted run of the same project is stored under.
	const noProjectDir =
		input.mode === 'director'
			? null
			: await scheduledNoProjectDirFor(
					ctx.db,
					ctx.config.web.dataDir,
					options.scheduledTaskExecutionId,
				);
	// data/director sits in the same checkout as the scheduler's directory, so it gets the same own
	// repository before its CLI runs there (scheduled/noProjectRepository.ts).
	if (input.mode === 'director') {
		await ensureDirectorRepository(ctx.config.web.dataDir, input.projectDir || ctx.rootDir);
	}
	const projectDir = canonicalProjectPath(
		input.mode === 'director'
			? input.projectDir || ctx.rootDir
			: (noProjectDir ?? (await ctx.resolveProjectPath(input.projectDir))),
	);
	// Layer the target project's .aidd/aidd.config.json over the user config (as a direct CLI
	// invocation would) so the values recorded and pinned on the child argv match what the
	// project actually configures. Director cycles run in data/director, not a project tree,
	// so they resolve from the user config alone.
	const { config: launchConfig } = await resolveLaunchConfig({
		base: ctx.config,
		projectDir: input.mode === 'director' ? null : projectDir,
	});
	const mode = input.mode ?? 'coding';
	const { substitution, target } = await resolveLaunchRest(
		launchConfig,
		ctx.config.web.dataDir,
		mode,
		input,
		options.backendChoice ?? 'standing',
	);
	const effectiveBackend = target.backend;
	const effectiveModel = target.model;
	const effectiveProvider = target.provider ?? null;
	const effectiveReasoningEffort = target.reasoningEffort;
	const { hold } = options;
	const worktree = await launchesInWorktree({
		hold,
		mode,
		projectDir,
		useWorktrees: ctx.config.web.useWorktrees,
	});
	const command = await buildLaunchCommand(
		ctx.rootDir,
		{
			...withoutLaunchTarget(input, substitution !== undefined),
			projectDir,
			worktree,
		},
		{
			backend: effectiveBackend,
			model: effectiveModel,
			reasoningEffort: effectiveReasoningEffort,
			triumvirate: launchConfig.triumvirate,
		},
		{
			hold,
			// Decided, like the directory, from the server-set execution id alone.
			workspaceRoot: scheduledNoProjectWorkspaceRoot(
				noProjectDir,
				ctx.config.applicationsRoot,
			),
		},
	);
	// A recipe's record was checked when the session started. One that is blocked since then is left to
	// the step's own run, which ends without work and says why, rather than failing the step.
	if (input.pipelineSessionId === undefined) {
		await refuseUnbuildableRun(projectDir, command.parsed);
	}
	const aiddProvenance = await resolveAiddRunProvenance(ctx.rootDir);
	const runId = createRunId();
	const startedAt = Date.now();
	const source: CliActiveRunSource = options.source ?? 'web';
	// Refuse to launch over a stop still pending for a live sibling run; clear only a stale
	// stop file (see launchStopGuard.ts for the shared-stop-file rationale). This guard precedes
	// every launch-owned artifact so a refusal leaves no transcript behind.
	await guardPendingProjectStop(ctx.db, projectDir);
	// Run-log retention: files under <web.dataDir>/run-logs are swept by
	// services/retention/cleanup.ts (terminal transcripts expire after TRANSCRIPT_MAX_AGE_MS,
	// the directory is held under TRANSCRIPT_MAX_BYTES oldest-first, and a project purge
	// removes its rows' transcripts). The CLI heartbeat writes scrubbed chunks (see
	// scrubSecrets) to this same path via the AIDD_EXT_LOG_PATH env handoff, so
	// high-confidence credential shapes are masked at write time.
	const logPath = join(ctx.config.web.dataDir, 'run-logs', `${runId}.log`);
	// Queue first, execute on admission. Every managed launch inserts as queued; admitQueuedRuns
	// then promotes rows to running inside one worker transaction that counts running rows, so
	// parallel callers cannot overshoot either ceiling, and only a promoted row is ever spawned.
	// The reverse order cannot be made safe: the detached hop is one-way (on Windows the pwsh
	// bridge has usually already fired Start-Process and exited by the time we could kill it), so
	// a spawn-then-check launch that loses the race leaves a live run with no row.
	//
	// The row is inserted pid-less. On POSIX recordSpawnedPid stamps the real child pid once it
	// exists; on Windows the spawned process is the transient bridge, so the pid stays null
	// until the first heartbeat mirrors the CLI pid onto the row.
	const queued = await withSqliteRetry(
		() =>
			ctx.commands.insertQueuedRun({
				values: {
					...aiddProvenance,
					backend: effectiveBackend,
					backendSubstitution: substitution?.note ?? null,
					chainedFromRunId: input.chainedFromRunId ?? null,
					commandArgsJson: JSON.stringify(command.args),
					directorCycleId: input.directorCycleId ?? null,
					driverId: input.driver?.driverId ?? null,
					driverKind: input.driver?.driverKind ?? null,
					driverSha256: input.driver?.driverSha256 ?? null,
					id: runId,
					initiator: options.initiator,
					...launcherColumns(options.launcher),
					logPath,
					mode,
					model: effectiveModel ?? null,
					pid: null,
					pipelineSessionId: input.pipelineSessionId ?? null,
					projectName: canonicalRunProjectName(command.projectName, mode, source),
					projectPath: projectDir,
					provider: effectiveProvider,
					reasoningEffort: effectiveReasoningEffort,
					scheduledTaskExecutionId: options.scheduledTaskExecutionId ?? null,
					source,
					startedAt,
					status: 'queued',
					// A run that joins a hold works in the worktree an earlier step made.
					worktreeBranch: hold?.pin?.branch ?? null,
					worktreePath: hold?.pin?.dir ?? null,
				},
			}),
		{ label: 'run.launch.queue' },
	).catch((err: unknown) => failLaunch(ctx.hub, runId, err));
	if (queued.kind === 'session-ended') {
		const ended = new HttpError('The pipeline session has ended, so no step can start.', 409);
		return failLaunch(ctx.hub, runId, ended);
	}
	try {
		await mkdir(dirname(logPath), { recursive: true });
		await writeFile(logPath, '');
	} catch (err) {
		await releaseRunSlot(ctx.commands, runId);
		await removeRejectedRunTranscript(logPath, runId);
		return failLaunch(ctx.hub, runId, err);
	}
	recordDataMovement({
		category: 'file',
		operation: 'run.log.write',
		status: 'success',
		summary: { runId },
		target: logPath,
	});
	recordDataMovement({
		category: 'database',
		operation: 'run.insert',
		status: 'success',
		summary: { mode, runId },
		target: 'runs',
	});
	await admitQueuedRuns(ctx, runId);
	const record = await getRun(ctx.db, runId);
	if (!record) throw new Error(`Run was not persisted: ${runId}`);
	if (record.status === 'queued') {
		ctx.hub.broadcast({ payload: { status: 'queued' }, runId, type: 'run_status' });
	}
	if (mode === 'audit' && record.status === 'running') ctx.onProjectChanged?.(projectDir);
	return record;
}
