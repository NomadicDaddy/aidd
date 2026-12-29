import type { AppUrlStatus } from 'aidd-shared/lib/appUrlProbe';

import { probeAppUrl } from 'aidd-shared/lib/appUrlProbe';
import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { readAppDeclaration } from 'aidd-shared/metadata/app-declaration';

import { webLogger } from '../../logger.ts';
import { encodeProjectId } from '../../paths.ts';
import { resolveTargetAppUrl } from '../run/targetAppUrl.ts';
import { KeyedQueue } from './keyedQueue.ts';
import { type AppLaunchRecord, isOtherInstance, type LaunchInstance } from './shared.ts';

/** How long a start waits for the app's address to answer before reporting it unavailable. */
const READY_TIMEOUT_MS = 60_000;
const READY_POLL_MS = 1_000;
/** How often run holders are checked for having ended by a path that reported nothing here. */
const REAP_INTERVAL_MS = 30_000;

/** The slice of AppLauncherService the lease uses; narrowed so tests can fake it. */
interface TargetAppLauncher {
	getStatus(projectId: string): Promise<AppLaunchRecord>;
	start(projectId: string): Promise<AppLaunchRecord>;
	/** Stops only `expected`, checked under the launcher's project lock. */
	stop(projectId: string, expected: LaunchInstance): Promise<AppLaunchRecord>;
}

interface TargetAppLeaseDeps {
	/** True once the run's row is terminal or gone, however it got there. */
	isRunFinished(runId: string): Promise<boolean>;
	launcher: TargetAppLauncher;
	probe?: (appUrl: string) => Promise<AppUrlStatus>;
	readyPollMs?: number;
	readyTimeoutMs?: number;
	reapIntervalMs?: number;
	/** A pipeline session's app address; the project's configured frontend address by default. */
	resolveAppUrl?: (projectPath: string) => Promise<null | string>;
	/** The aidd checkout, whose app is the panel itself and is never leased. */
	rootDir: string;
}

/** What a holder is told: nothing when the app answers, otherwise why it could not be brought up. */
interface TargetAppGrant {
	unavailableReason?: string;
}

interface ProjectLease {
	appUrl: string;
	holders: Set<string>;
	/** The instance aidd started, identified the way the launcher records it; null when aidd
	 * started nothing (the app was already up, or could not be started). */
	started: LaunchInstance | null;
}

const instanceOf = (record: AppLaunchRecord): LaunchInstance => ({
	pid: record.pid,
	startedAt: record.startedAt,
});

const runHolder = (runId: string): string => `run:${runId}`;
const sessionHolder = (sessionId: string): string => `session:${sessionId}`;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Brings a project's app up for the runs and pipeline sessions that verify against it, and takes it
 * down again when the last of them ends — but only an app aidd itself started.
 *
 * Without it a managed run against a non-dogfood project was handed the configured address and told
 * the app was launched outside its session, so whenever the app happened to be down every record
 * needing live UI verification parked. An app that was already running is reused and never stopped;
 * one the operator stops or restarts while aidd holds it is theirs again, and is not stopped either.
 * Holders are counted, so a pipeline session keeps the app up between its step runs. Leases live in
 * memory: if the panel restarts, an app aidd started stays up and the launcher's boot reconcile owns it.
 */
export class TargetAppLease {
	private readonly deps: TargetAppLeaseDeps;
	private readonly leases = new Map<string, ProjectLease>();
	/** Per project, one acquire, release or watchdog restart at a time: two runs start an app once,
	 * and a restarted instance has its owner before anything sees it. */
	private readonly queue = new KeyedQueue();
	private readonly holderProjects = new Map<string, string>();
	/** The instance aidd owned at a project's last release, so a watchdog restart of it queued behind
	 * that release is still aidd's. Kept: nothing says whether a restart is pending. */
	private readonly retired = new Map<string, LaunchInstance>();
	private reapTimer: null | ReturnType<typeof setInterval> = null;

	constructor(deps: TargetAppLeaseDeps) {
		this.deps = deps;
	}

	/**
	 * Hold the app for one run. Released when the run ends (see reap).
	 * @param projectPath The project whose app the run verifies against.
	 * @param appUrl The app's configured address.
	 * @param runId The run taking the hold.
	 * @returns Nothing when the app answers, otherwise why it could not be brought up.
	 */
	async holdForRun(projectPath: string, appUrl: string, runId: string): Promise<TargetAppGrant> {
		const grant = await this.acquire(projectPath, appUrl, runHolder(runId));
		this.ensureReapTimer();
		return grant;
	}

	/**
	 * Hold the app for a pipeline session, across all of its step runs, so it is not stopped and
	 * started again between steps. Nothing for a project with no configured app address, or for
	 * the aidd checkout itself, whose app is the panel doing the launching.
	 * @param projectPath The project whose app the session's steps verify against.
	 * @param sessionId The pipeline session taking the hold.
	 * @returns Nothing when the app answers, otherwise why it could not be brought up.
	 */
	async holdForSession(projectPath: string, sessionId: string): Promise<TargetAppGrant> {
		if (comparablePath(projectPath) === comparablePath(this.deps.rootDir)) return {};
		const appUrl = await (this.deps.resolveAppUrl ?? resolveTargetAppUrl)(projectPath);
		if (!appUrl) return {};
		return await this.acquire(projectPath, appUrl, sessionHolder(sessionId));
	}

	async releaseRun(runId: string): Promise<void> {
		await this.release(runHolder(runId));
	}

	async releaseSession(sessionId: string): Promise<void> {
		await this.release(sessionHolder(sessionId));
	}

	/**
	 * Release every run holder whose run has ended. Called whenever any run reaches a terminal
	 * state, and on a timer, so a run ended by any path — finished, cancelled, killed, reconciled
	 * dead — gives its hold back.
	 */
	async reap(): Promise<void> {
		const runs = [...this.holderProjects.keys()].filter((holder) => holder.startsWith('run:'));
		for (const holder of runs) {
			const finished = await this.deps
				.isRunFinished(holder.slice('run:'.length))
				.catch(() => false);
			if (finished) await this.release(holder);
		}
		if (![...this.holderProjects.keys()].some((holder) => holder.startsWith('run:'))) {
			this.stopReapTimer();
		}
	}

	dispose(): void {
		this.stopReapTimer();
	}

	private async acquire(
		projectPath: string,
		appUrl: string,
		holder: string,
	): Promise<TargetAppGrant> {
		return await this.queue.run(projectPath, async () => {
			const lease = this.leases.get(projectPath) ?? {
				appUrl,
				holders: new Set(),
				started: null,
			};
			this.leases.set(projectPath, lease);
			lease.holders.add(holder);
			this.holderProjects.set(holder, projectPath);
			return await this.bringUp(projectPath, lease);
		});
	}

	private async bringUp(projectPath: string, lease: ProjectLease): Promise<TargetAppGrant> {
		if ((await this.probe(lease.appUrl)) === 'live') return {};
		const projectId = encodeProjectId(projectPath);
		const current = await this.readOwnership(projectId, lease);
		if (current?.status === 'running') {
			const who = lease.started ? 'aidd started it' : 'the launcher shows it running';
			return { unavailableReason: `${who}, but ${lease.appUrl} does not answer` };
		}
		// A run starts a declared app itself, on a copy of its fixture; started here it uses real data.
		if ((await readAppDeclaration(projectPath)).kind !== 'absent') return {};
		return await this.start(projectPath, projectId, lease);
	}

	/**
	 * Read the launcher's record and drop aidd's claim if it no longer names aidd's instance: an
	 * operator stop or replacement makes what runs now theirs.
	 * @param projectId The project's launcher id.
	 * @param lease The project's lease, whose claim is updated.
	 * @returns The launcher's record, or null when it could not be read.
	 */
	private async readOwnership(
		projectId: string,
		lease: ProjectLease,
	): Promise<AppLaunchRecord | null> {
		const current = await this.deps.launcher.getStatus(projectId).catch(() => null);
		const stillOurs =
			current?.status === 'running' && !isOtherInstance(current, lease.started ?? undefined);
		if (!stillOurs) lease.started = null;
		return current;
	}

	private async start(
		projectPath: string,
		projectId: string,
		lease: ProjectLease,
	): Promise<TargetAppGrant> {
		const { appUrl } = lease;
		let record: AppLaunchRecord;
		try {
			record = await this.deps.launcher.start(projectId);
		} catch (err) {
			return { unavailableReason: `aidd could not start it: ${errorText(err)}` };
		}
		lease.started = instanceOf(record);
		webLogger.info({ appUrl, projectPath }, 'started the target app for a run');
		if (await this.waitUntilLive(appUrl)) return {};
		const seconds = Math.round((this.deps.readyTimeoutMs ?? READY_TIMEOUT_MS) / 1000);
		return {
			unavailableReason: `aidd started it (${record.command}), but ${appUrl} did not answer within ${seconds}s`,
		};
	}

	private async release(holder: string): Promise<void> {
		const projectPath = this.holderProjects.get(holder);
		if (projectPath === undefined) return;
		this.holderProjects.delete(holder);
		await this.queue.run(projectPath, async () => {
			const lease = this.leases.get(projectPath);
			if (!lease) return;
			lease.holders.delete(holder);
			if (lease.holders.size > 0) return;
			this.leases.delete(projectPath);
			if (!lease.started) return;
			// Kept so a watchdog restart of this instance still in flight is stopped when it lands.
			this.retired.set(projectPath, lease.started);
			await this.stopIfStillOurs(projectPath, lease.started);
		});
	}

	// Stop only the instance aidd started. One the operator put in its place is theirs, and the
	// launcher checks that under its own project lock, so a replacement cannot slip in between.
	private async stopIfStillOurs(projectPath: string, started: LaunchInstance): Promise<void> {
		try {
			await this.deps.launcher.stop(encodeProjectId(projectPath), started);
		} catch (err) {
			webLogger.warn({ err, projectPath }, 'failed to stop the target app aidd started');
		}
	}

	/**
	 * The watchdog's restart of a crashed app, run in the project's queue. A restart of aidd's
	 * instance is aidd's: kept for its holders, or stopped with none left. An operator's stays theirs.
	 * @param projectPath The project whose app crashed.
	 * @param crashed The launcher's record of the instance that crashed.
	 * @param start Starts the new instance.
	 * @returns The launcher's record of the new instance.
	 */
	async restartCrashed(
		projectPath: string,
		crashed: AppLaunchRecord,
		start: () => Promise<AppLaunchRecord>,
	): Promise<AppLaunchRecord> {
		return await this.queue.run(projectPath, async () => {
			const restarted = await start();
			const lease = this.leases.get(projectPath);
			const owned = [lease?.started, this.retired.get(projectPath)];
			if (owned.some((instance) => instance && !isOtherInstance(crashed, instance))) {
				this.retired.delete(projectPath);
				if (lease) lease.started = instanceOf(restarted);
				else await this.stopIfStillOurs(projectPath, instanceOf(restarted));
			}
			return restarted;
		});
	}

	private async waitUntilLive(appUrl: string): Promise<boolean> {
		const deadline = Date.now() + (this.deps.readyTimeoutMs ?? READY_TIMEOUT_MS);
		for (;;) {
			if ((await this.probe(appUrl)) === 'live') return true;
			if (Date.now() >= deadline) return false;
			await Bun.sleep(this.deps.readyPollMs ?? READY_POLL_MS);
		}
	}

	private async probe(appUrl: string): Promise<AppUrlStatus> {
		return await (this.deps.probe ?? probeAppUrl)(appUrl);
	}

	private ensureReapTimer(): void {
		if (this.reapTimer) return;
		this.reapTimer = setInterval(() => {
			void this.reap();
		}, this.deps.reapIntervalMs ?? REAP_INTERVAL_MS);
		this.reapTimer.unref?.();
	}

	private stopReapTimer(): void {
		if (!this.reapTimer) return;
		clearInterval(this.reapTimer);
		this.reapTimer = null;
	}
}
