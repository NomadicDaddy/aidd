import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import { stopChildTree } from 'aidd-shared/lib/processStop';

import type { WebDatabase } from '../db/client.ts';
import type { DbCommands } from '../db/commands.ts';
import type {
	LandSessionRequest,
	PipelineSessionLook,
	PipelineSessionRecord,
	PipelineSessionReport,
	PipelineSessionStatus,
	SendBackRequest,
	SessionEvidence,
	SessionLanding,
	SessionSending,
} from '../types.ts';
import type { WebSocketHub } from '../webSocketHub.ts';
import type { TargetAppLease } from './appLauncher/targetAppLease.ts';
import type { AppWatchdog } from './appLauncher/watchdog.ts';
import type { CursorPage } from './pagination.ts';
import type { LaunchPipelineInput, PipelineSessionRow } from './pipeline/types.ts';
import type { ProjectService } from './projectService.ts';
import type { RunService } from './runService.ts';
import type { SkillService } from './skillService.ts';
import type { TelemetryService } from './telemetryService.ts';

import { webLogger } from '../logger.ts';
import { BroadcastService } from './pipeline/broadcastService.ts';
import { NOT_PREPARED } from './pipeline/claimedSession.ts';
import { LaunchService } from './pipeline/launchService.ts';
import { ReportBuilder } from './pipeline/reportBuilder.ts';
import { SessionLifecycle } from './pipeline/sessionLifecycle.ts';
import { dumpSessionMetrics } from './pipeline/sessionMetricsDump.ts';
import { StepExecutor } from './pipeline/stepExecutor.ts';
import { RecipeNotFoundError, type RecipeService } from './recipeService.ts';
import { scheduledNoProjectDirFor } from './scheduled/noProjectDir.ts';

export class PipelineService {
	private readonly activeExecutions = new Map<string, Promise<void>>();
	// Closed at shutdown: no new or resumed session starts; running ones drain.
	private readonly admission = { closed: false };
	private readonly activeShellProcesses = new Map<string, Set<ReturnType<typeof Bun.spawn>>>();
	private readonly stopFlags = new Set<string>();
	// The subset of stopFlags whose stop was forced; cleared with stopFlags when a session finishes.
	private readonly forceStopFlags = new Set<string>();
	private readonly report: ReportBuilder;
	private readonly lifecycle: SessionLifecycle;
	private readonly launch: LaunchService;
	private readonly recipeService: RecipeService;
	private readonly runService: RunService;

	constructor(input: {
		appWatchdog?: AppWatchdog;
		commands: DbCommands;
		db: WebDatabase;
		hub: WebSocketHub;
		projectService: ProjectService;
		recipeService: RecipeService;
		runService: RunService;
		skillService: SkillService;
		targetAppLease?: TargetAppLease;
		telemetryService: TelemetryService;
	}) {
		this.recipeService = input.recipeService;
		this.runService = input.runService;
		const broadcast = new BroadcastService(input.hub);
		this.report = new ReportBuilder(input.db, input.recipeService);
		this.lifecycle = new SessionLifecycle({
			activeExecutions: this.activeExecutions,
			activeShellProcesses: this.activeShellProcesses,
			broadcast,
			db: input.db,
			forceStopFlags: this.forceStopFlags,
			report: this.report,
			runService: input.runService,
			stopFlags: this.stopFlags,
			telemetryService: input.telemetryService,
		});
		const reportForDump = this.report;
		const stepExecutor = new StepExecutor({
			activeShellProcesses: this.activeShellProcesses,
			afterTopLevelStep: (sessionId, projectDir) =>
				dumpSessionMetrics(reportForDump, sessionId, projectDir),
			db: input.db,
			forceStopFlags: this.forceStopFlags,
			getAllowedRoots: () => input.projectService.getAllowedRoots(),
			lifecycle: this.lifecycle,
			noProjectDirFor: (executionId) =>
				scheduledNoProjectDirFor(input.db, input.projectService.getDataDir(), executionId),
			recipeService: input.recipeService,
			runService: input.runService,
			skillService: input.skillService,
			stopFlags: this.stopFlags,
			telemetryService: input.telemetryService,
		});
		this.launch = new LaunchService({
			activeExecutions: this.activeExecutions,
			admission: this.admission,
			...(input.appWatchdog ? { appWatchdog: input.appWatchdog } : {}),
			...(input.targetAppLease ? { targetAppLease: input.targetAppLease } : {}),
			broadcast,
			commands: input.commands,
			db: input.db,
			forceStopFlags: this.forceStopFlags,
			lifecycle: this.lifecycle,
			projectService: input.projectService,
			recipeService: input.recipeService,
			report: this.report,
			stepExecutor,
			stopFlags: this.stopFlags,
			telemetryService: input.telemetryService,
		});
	}

	getLook(id: string): Promise<null | PipelineSessionLook | undefined> {
		return this.report.getLook(id);
	}

	landWork(
		id: string,
		request: LandSessionRequest,
		rootDir: string,
	): Promise<SessionLanding | undefined> {
		return this.report.landWork(id, request, rootDir);
	}

	sendBack(
		id: string,
		request: SendBackRequest,
		launcher: RunLauncher,
	): Promise<SessionSending | undefined> {
		return this.report.sendBack(id, request, { launch: this.launch, launcher });
	}

	getEvidence(id: string, path: string): Promise<SessionEvidence | undefined> {
		return this.report.getEvidence(id, path);
	}

	getReport(id: string): Promise<PipelineSessionReport | undefined> {
		return this.report.getReport(id);
	}

	countActiveSessions(): Promise<number> {
		return this.report.countActiveSessions();
	}

	getSession(id: string): Promise<PipelineSessionRecord | undefined> {
		return this.report.getSession(id);
	}

	launchRecipe(input: LaunchPipelineInput): Promise<PipelineSessionRecord> {
		return this.launch.launchRecipe(input);
	}

	listSessions(
		options: { cursor?: string; limit?: number } = {},
	): Promise<CursorPage<PipelineSessionRecord>> {
		return this.report.listSessions(options);
	}

	listWaitingSessions(): Promise<PipelineSessionRecord[]> {
		return this.report.listWaitingSessions();
	}

	// Resume in-flight pipeline sessions across web restarts. Per-step CLI runs detach
	// via launchRun + the cli heartbeat, so when web comes back up the orchestration
	// loop is the only thing missing — we rebuild it from the persisted recipe + step
	// results and re-attach to any still-running managed runs. Sessions whose recipe
	// is gone, or whose in-flight step was a shell/hook that died with web, are failed
	// inline (the in-flight step is marked failed; the session terminates per onFailure).
	// `onlyId` limits it to one session, for a panel that is already running others.
	async resumeStaleSessions(onlyId?: string): Promise<void> {
		const { failedCount, resumable } = await this.lifecycle.reconcileStaleSessions(
			(session) => this.classifySessionForResume(session),
			onlyId,
		);
		let resumedCount = 0;
		for (const entry of resumable) {
			try {
				const recipe = await this.recipeService.readRecipe(entry.session.recipeId);
				this.launch.resumeSession({
					recipe,
					resolution: entry.resolution,
					session: entry.session,
				});
				resumedCount += 1;
			} catch (err) {
				webLogger.warn(
					{ err, sessionId: entry.session.id },
					'pipelineService.resumeStaleSessions: failed to relaunch session',
				);
			}
		}
		// Ended sessions whose hold the last web process didn't get to close.
		await this.runService.closeEndedSessionHolds();
		if (resumedCount > 0 || failedCount > 0) {
			webLogger.info(
				{ failedCount, resumedCount },
				'pipelineService.resumeStaleSessions: reconciled in-flight pipeline sessions',
			);
		}
	}

	private async classifySessionForResume(
		session: PipelineSessionRow,
	): Promise<{ fail: string } | Awaited<ReturnType<SessionLifecycle['deriveResumeResolution']>>> {
		if (session.errorMessage === NOT_PREPARED) return { fail: NOT_PREPARED };
		try {
			await this.recipeService.readRecipe(session.recipeId);
		} catch (err) {
			if (err instanceof RecipeNotFoundError) {
				return {
					fail: `Recipe not found; pipeline session cannot be resumed: ${session.recipeId}`,
				};
			}
			throw err;
		}
		return await this.lifecycle.deriveResumeResolution(session);
	}

	async stopSession(
		id: string,
		options: { force?: boolean | undefined } = {},
	): Promise<PipelineSessionStatus> {
		const status = await this.lifecycle.stopSession(id, options);
		// A run of a session nothing here was executing is still working: wait for it from now on.
		if (status !== 'stopping' || this.activeExecutions.has(id)) return status;
		await this.resumeStaleSessions(id);
		return (await this.report.getSession(id))?.status ?? status;
	}

	/** At shutdown, before anything else: refuse every new or resumed session from now on. */
	closeAdmission(): void {
		this.admission.closed = true;
	}

	// Mark every in-flight session for stop and synchronously kill any tracked shell
	// processes. Does not await execution promises or process exits — those are owned by
	// background catches in LaunchService.launchRecipe and StepExecutor, which swallow any
	// post-close DB rejection. Synchronous and non-blocking so test teardown can close the
	// SQLite handle immediately after calling this.
	signalStopAll(): void {
		for (const sessionId of this.activeExecutions.keys()) {
			this.stopFlags.add(sessionId);
		}
		for (const shellProcesses of this.activeShellProcesses.values()) {
			for (const childProcess of shellProcesses) {
				// Before the kill: on Windows this takes hold of the shell while it is certainly
				// still ours. Failure is non-fatal.
				void stopChildTree(childProcess.pid).catch(() => undefined);
				try {
					childProcess.kill();
				} catch {
					// best-effort cleanup; the process may have already exited
				}
			}
		}
	}
}
