import { stopOwned } from 'aidd-shared/lib/processStop';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';
import type { ProjectService } from '../projectService.ts';

import { appLaunches } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { encodeProjectId } from '../../paths.ts';
import { HttpError } from '../errors.ts';
import { restartAfterBoot } from './bootRestart.ts';
import { DescendantSampler } from './descendantSampler.ts';
import { assertExitSettled, type DrainOutcome, LaunchedChildren } from './exitTracking.ts';
import { type LaunchCommands, resolveLaunchCommands } from './launchCommands.ts';
import {
	lastMeaningfulLines,
	runProjectCommand,
	signalAppStop,
	spawnCommand,
} from './launchProcess.ts';
import { withProjectLock } from './projectLock.ts';
import {
	getStatus as getStatusInternal,
	readRow,
	reconcileOnBoot,
	type ReconciliationDeps,
	toRecord,
} from './reconciliation.ts';
import {
	type AppLaunchRecord,
	type AppLaunchStatus,
	type CommandArgs,
	commandLabel,
	isOtherInstance,
	type LaunchInstance,
} from './shared.ts';
import { primarySpernakitPid } from './spernakitPidFiles.ts';
import { allLaunchStatuses, persistRunningRow } from './statuses.ts';

const SPERNAKIT_START_COMMAND = ['bun', 'run', 'start'] as const;
const SPERNAKIT_STOP_COMMAND = ['bun', 'run', 'stop'] as const;
/** Number of trailing non-empty output lines surfaced in a failure message. */
const FAILURE_TAIL_LINES = 12;
/** How long a stop waits for a stopped child's exit handling before it reports a 504. */
const EXIT_DRAIN_MS = 10_000;

interface LauncherDeps {
	db: WebDatabase;
	/** The stop's wait for exit handling, EXIT_DRAIN_MS unless a test sets it short. */
	exitDrainMs?: number;
	hub?: WebSocketHub;
	projectService: ProjectService;
}

export class AppLauncherService {
	private readonly db: WebDatabase;
	private readonly hub: undefined | WebSocketHub;
	private readonly projectService: ProjectService;
	private readonly exitDrainMs: number;
	private readonly children = new LaunchedChildren();
	/** Project paths the launcher is deliberately stopping, so the generic exit handler never labels
	 * such a stop 'crashed' when the killed `bun run dev` exits non-zero without a signal (Windows). */
	private readonly stopping = new Set<string>();
	/** What each running app spawned, so an exit can sweep what it left behind. */
	private readonly descendants = new DescendantSampler((path) => this.children.isRunning(path));

	constructor(deps: LauncherDeps) {
		this.db = deps.db;
		this.exitDrainMs = deps.exitDrainMs ?? EXIT_DRAIN_MS;
		this.hub = deps.hub;
		this.projectService = deps.projectService;
	}

	private get reconDeps(): ReconciliationDeps {
		return { db: this.db };
	}

	/**
	 * Broadcast an app-launch lifecycle change so the frontend can invalidate the
	 * app-launch and port-status query keys without client-side polling. A started
	 * or stopped app is also exactly when its dev/start ports come up or down.
	 * @param projectPath
	 * @param status
	 */
	private broadcastStatus(projectPath: string, status: AppLaunchStatus): void {
		this.hub?.broadcast({
			payload: { projectId: encodeProjectId(projectPath), status },
			type: 'app_launch',
		});
	}

	async reconcileOnBoot(): Promise<void> {
		const held = {
			start: (projectId: string) => this.startHeld(projectId),
			stop: (projectId: string) => this.stopHeld(projectId),
		};
		void restartAfterBoot(held, this.reconDeps, await reconcileOnBoot(this.reconDeps));
	}

	async start(projectId: string): Promise<AppLaunchRecord> {
		const projectPath = await this.projectService.resolveDiscoveredProject(projectId);
		return await withProjectLock(projectPath, () => this.startHeld(projectId));
	}

	async stop(projectId: string, expected?: LaunchInstance): Promise<AppLaunchRecord> {
		const projectPath = await this.projectService.resolveDiscoveredProject(projectId);
		return await withProjectLock(projectPath, () => this.stopHeld(projectId, expected));
	}

	/**
	 * start() for a caller already holding the project's lock, as a boot restart does.
	 * @param projectId The project to start.
	 * @returns Its launch record.
	 */
	private async startHeld(projectId: string): Promise<AppLaunchRecord> {
		const projectPath = await this.projectService.resolveDiscoveredProject(projectId);
		// An exited child's write lands before this start reconciles; a live one gets the 409 below.
		const live = this.children.isRunning(projectPath);
		if (!live) await this.children.settle(projectPath, 'start', this.exitDrainMs);
		const commands = await resolveLaunchCommands(projectPath);
		const current = await getStatusInternal(this.reconDeps, projectId, projectPath);
		if (current.status === 'running') {
			throw new HttpError(`App is already running for project (pid ${current.pid})`, 409);
		}
		// Again last before the spawn, with no await after it, for a child that exited during this
		// start: its write lands before a replacement owns the row (#70297, #70310, #70327).
		await this.children.settle(projectPath, 'start', this.exitDrainMs);
		if (commands.kind === 'spernakit') {
			return await this.startSpernakit(projectPath, commands.start);
		}
		return await this.startGeneric(projectPath, commands);
	}

	/**
	 * stop() for a caller already holding the project's lock, as a boot restart does.
	 * @param projectId The project to stop.
	 * @param expected The instance to stop. Checked here, under the lock the stop holds, so a
	 * replacement started in between is left running.
	 * @returns Its launch record.
	 */
	private async stopHeld(projectId: string, expected?: LaunchInstance): Promise<AppLaunchRecord> {
		const projectPath = await this.projectService.resolveDiscoveredProject(projectId);
		const current = await readRow(this.reconDeps, projectPath);
		if (!current) throw new HttpError('No launch record for project', 404);
		if (current.status !== 'running') return await this.settledRecord(projectPath, current);
		if (isOtherInstance(current, expected)) return toRecord(current);
		const startedAsSpernakit = current.command === commandLabel(SPERNAKIT_START_COMMAND);
		this.stopping.add(projectPath);
		let outcome: DrainOutcome = 'none';
		try {
			const spernakitStop = startedAsSpernakit ? SPERNAKIT_STOP_COMMAND : undefined;
			await signalAppStop(projectPath, current, spernakitStop);
			// The stopped child's exit handler writes its status; markStopped must come after it.
			outcome = await this.children.drain(projectPath, current.pid, this.exitDrainMs);
		} finally {
			// On a timeout the mark stays, so the late exit is still judged an intentional stop.
			if (outcome !== 'timeout') this.stopping.delete(projectPath);
		}
		assertExitSettled(outcome, projectPath, 'stop', this.exitDrainMs);
		return await this.markStopped(current, projectPath);
	}

	/**
	 * A row already down: a child of this process that exited may still be writing its status.
	 * @param projectPath The project being stopped.
	 * @param known The row as the stop first read it.
	 * @returns The row once that write has settled.
	 */
	private async settledRecord(
		projectPath: string,
		known: typeof appLaunches.$inferSelect,
	): Promise<AppLaunchRecord> {
		await this.children.settle(projectPath, 'stop', this.exitDrainMs);
		return toRecord((await readRow(this.reconDeps, projectPath)) ?? known);
	}

	async getStatus(projectId: string): Promise<AppLaunchRecord> {
		const projectPath = await this.projectService.resolveDiscoveredProject(projectId);
		return getStatusInternal(this.reconDeps, projectId, projectPath);
	}

	async getAllStatuses(): Promise<AppLaunchRecord[]> {
		return await allLaunchStatuses({ db: this.db, projectService: this.projectService });
	}

	private async startGeneric(
		projectPath: string,
		commands: LaunchCommands,
	): Promise<AppLaunchRecord> {
		let child: ReturnType<typeof Bun.spawn>;
		try {
			child = spawnCommand(commands.start, projectPath);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			throw new HttpError(`Failed to spawn app process: ${message}`, 500);
		}
		child.unref();
		const pid = child.pid;
		const startedAt = Date.now();
		this.children.track(projectPath, child, async () => {
			const code = child.exitCode;
			const signal = child.signalCode;
			// A launch command starts its servers detached, and when it dies on its own nothing has
			// signalled them: an orphaned Vite kept port 5173 after a crash and failed every
			// restart after it. stopTrackedPid sweeps a stop; this is the exit nobody asked for.
			const orphans = this.descendants.stop(projectPath);
			const intentionalStop = this.stopping.delete(projectPath);
			const stoppedAt = Date.now();
			const status: AppLaunchStatus =
				intentionalStop || code === 0 || signal !== null ? 'stopped' : 'crashed';
			// Awaited, so a stop waiting on this handling writes after it (Roger #70218).
			try {
				await this.db
					.update(appLaunches)
					.set({ status, stoppedAt, updatedAt: stoppedAt })
					.where(eq(appLaunches.projectPath, projectPath))
					.run();
			} catch (err) {
				webLogger.error(
					{ err, pid, projectPath, status },
					'app launcher exit status write failed',
				);
			}
			webLogger.info({ code, pid, projectPath, signal, status }, 'app launcher child exited');
			this.broadcastStatus(projectPath, status);
			// After the status is published, so a stop still reports promptly. An intentional stop
			// has already swept, so this normally finds nothing.
			const killed = (await stopOwned(orphans)).stopped.length;
			if (killed > 0) {
				webLogger.info(
					{ killed, pid, projectPath, status },
					'app launcher killed processes the exited app left holding resources',
				);
			}
		});
		this.descendants.start(projectPath, pid);
		return await this.persistRunning(projectPath, commands.label, pid, startedAt);
	}

	private async startSpernakit(
		projectPath: string,
		command: CommandArgs,
	): Promise<AppLaunchRecord> {
		const result = await runProjectCommand(projectPath, command);
		if (result.code !== 0) {
			const exit =
				result.code === null ? `signal ${result.signal}` : `exit code ${result.code}`;
			webLogger.error(
				{
					code: result.code,
					command: commandLabel(command),
					output: result.output,
					projectPath,
					signal: result.signal,
				},
				'app launcher start command failed',
			);
			const detail = lastMeaningfulLines(result.output, FAILURE_TAIL_LINES);
			throw new HttpError(
				`App start command failed (${exit}).${detail ? `\n${detail}` : ' No output captured.'}`,
				500,
			);
		}
		const pid = await primarySpernakitPid(projectPath);
		const startedAt = Date.now();
		return await this.persistRunning(projectPath, commandLabel(command), pid, startedAt);
	}

	private async persistRunning(
		projectPath: string,
		command: string,
		pid: null | number,
		startedAt: number,
	): Promise<AppLaunchRecord> {
		const record = await persistRunningRow(this.db, { command, pid, projectPath, startedAt });
		webLogger.info({ pid, projectPath }, 'app launcher started child');
		this.broadcastStatus(projectPath, 'running');
		return record;
	}

	private async markStopped(
		current: typeof appLaunches.$inferSelect,
		projectPath: string,
	): Promise<AppLaunchRecord> {
		const stoppedAt = Date.now();
		await this.db
			.update(appLaunches)
			.set({ status: 'stopped', stoppedAt, updatedAt: stoppedAt })
			.where(eq(appLaunches.projectPath, projectPath));
		webLogger.info({ pid: current.pid, projectPath }, 'app launcher stopped child');
		this.broadcastStatus(projectPath, 'stopped');
		return toRecord({
			...current,
			status: 'stopped',
			stoppedAt,
		});
	}
}
