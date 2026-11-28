/**
 * The generic app children this launcher process spawned, each with the promise of its exit
 * handling (remediation-20261122-app-launcher-test-closes-database-under-exit-handler, clause 5).
 * A child stays here until that handling has settled, even after its process has exited, so a
 * stop can wait for the handler's status write before it writes its own (Roger #70230).
 */
import { webLogger } from '../../logger.ts';
import { HttpError } from '../errors.ts';

type Child = ReturnType<typeof Bun.spawn>;

interface Tracked {
	child: Child;
	exited: boolean;
	work: Promise<void>;
}

/** How a bounded wait for a child's exit handling ended. */
export type DrainOutcome = 'none' | 'settled' | 'timeout';

export class LaunchedChildren {
	private readonly tracked = new Map<string, Tracked>();

	/**
	 * Records a child and runs `onExit` once its process exits. The child is forgotten when that
	 * handling settles. A failure is logged here, so the handling never rejects unobserved.
	 * @param projectPath The project the child was launched for.
	 * @param child The spawned process.
	 * @param onExit The exit handling, which owns the status write.
	 * @throws Error when the project's previous child is still tracked: its exit write could land on
	 * the new launch's row, so a start drains it first (Roger #70297).
	 */
	track(projectPath: string, child: Child, onExit: () => Promise<void>): void {
		if (this.tracked.has(projectPath))
			throw new Error(
				`app launcher: ${projectPath} still has a previous launch's exit pending`,
			);
		const entry: Tracked = { child, exited: false, work: Promise.resolve() };
		entry.work = child.exited
			.then(async () => {
				entry.exited = true;
				await onExit();
			})
			.catch((err: unknown) => {
				webLogger.error(
					{ err, pid: child.pid, projectPath },
					'app launcher exit handling failed',
				);
			})
			.finally(() => {
				if (this.tracked.get(projectPath) === entry) this.tracked.delete(projectPath);
			});
		this.tracked.set(projectPath, entry);
	}

	/**
	 * Whether the project has a child of this process whose process has not exited yet.
	 * @param projectPath The project to check.
	 * @returns True while that child runs.
	 */
	isRunning(projectPath: string): boolean {
		const entry = this.tracked.get(projectPath);
		return entry !== undefined && !entry.exited;
	}

	/**
	 * Waits, up to `deadlineMs`, for the exit handling of this process's child for the project.
	 * @param projectPath The project whose child to wait for.
	 * @param pid Only the child launched with this pid; null for any child this process holds.
	 * @param deadlineMs The longest wait.
	 * @returns 'none' when there is no such child, else whether its handling settled in time.
	 */
	async drain(
		projectPath: string,
		pid: null | number,
		deadlineMs: number,
	): Promise<DrainOutcome> {
		const entry = this.tracked.get(projectPath);
		if (!entry || (pid !== null && entry.child.pid !== pid)) return 'none';
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<'timeout'>((resolve) => {
			timer = setTimeout(() => resolve('timeout'), deadlineMs);
		});
		try {
			return await Promise.race([entry.work.then(() => 'settled' as const), deadline]);
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * drain() for any child this process holds for the project, failing on a timeout.
	 * @param projectPath The project being stopped or started.
	 * @param action What the caller is doing.
	 * @param deadlineMs The longest wait.
	 * @throws HttpError 504 when the exit handling did not finish in time.
	 */
	async settle(projectPath: string, action: 'start' | 'stop', deadlineMs: number): Promise<void> {
		assertExitSettled(
			await this.drain(projectPath, null, deadlineMs),
			projectPath,
			action,
			deadlineMs,
		);
	}
}

/**
 * Turns a stop's or start's unfinished wait into its failure. A stop has written nothing when it
 * throws, and a start has started nothing; trying again drains the same child again.
 * @param outcome How the wait ended.
 * @param projectPath The project being stopped or started.
 * @param action What the caller was doing, which is what to retry.
 * @param deadlineMs The wait it had.
 * @throws HttpError 504 when the exit handling did not finish in time.
 */
export function assertExitSettled(
	outcome: DrainOutcome,
	projectPath: string,
	action: 'start' | 'stop',
	deadlineMs: number,
): void {
	if (outcome !== 'timeout') return;
	const seconds = String(deadlineMs / 1000);
	webLogger.warn({ action, projectPath, seconds }, 'app launcher: exit handling unfinished');
	const result =
		action === 'start'
			? 'nothing was started. Start it again to retry.'
			: 'its status is unchanged. Stop it again to retry.';
	throw new HttpError(
		`The app's exit handling did not finish within ${seconds} s; ${result}`,
		504,
	);
}
