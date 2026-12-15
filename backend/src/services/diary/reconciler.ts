import { relative } from 'node:path';

// When the diary service re-reads a project's `.aidd/diary/` files, and what it last found it
// couldn't read (diary-frontmatter-parse-failure-is-reported). Each project is scanned at most once
// per TTL. Reads that arrive while a scan is running wait for that scan rather than starting
// another or returning before it finishes, and a project's timestamp and diagnostics are published
// together only when its scan succeeds, so every read inside the window sees the same snapshot.

export const RECONCILE_TTL_MS = 15_000;

/** A diary file the last scan couldn't read: its project, its project-relative path and why. */
export interface DiarySkippedFile {
	path: string;
	project: string;
	reason: string;
}

/** Scans one project into the index and returns the files it skipped, with their full paths. */
export type ScanAndStore = (
	projectPath: string,
	projectName: string,
) => Promise<{ error: string; path: string }[]>;

export interface DiaryProject {
	name: string;
	path: string;
}

function projectKey(projectPath: string): string {
	return projectPath.replaceAll('/', '\\').toLowerCase();
}

export class DiaryReconciler {
	private allInFlight: Promise<void> | undefined;
	private allReconciledAt = 0;
	private readonly inFlight = new Map<string, Promise<void>>();
	private readonly reconciledAt = new Map<string, number>();
	private readonly scanAndStore: ScanAndStore;
	private readonly skippedByProject = new Map<string, DiarySkippedFile[]>();

	constructor(scanAndStore: ScanAndStore) {
		this.scanAndStore = scanAndStore;
	}

	/**
	 * Reconcile one project unless it was reconciled inside the TTL or a scan is already running.
	 * @param projectPath The project's resolved path.
	 * @param projectName Its display name, carried on its diagnostics.
	 */
	async project(projectPath: string, projectName: string): Promise<void> {
		const key = projectKey(projectPath);
		if (Date.now() - (this.reconciledAt.get(key) ?? 0) < RECONCILE_TTL_MS) return;
		const running = this.inFlight.get(key) ?? this.scan(key, projectPath, projectName);
		this.inFlight.set(key, running);
		await running;
	}

	/**
	 * Reconcile every listed project, then forget diagnostics for projects no longer listed.
	 * @param listProjects Lists the projects inside the configured roots now.
	 */
	async all(listProjects: () => Promise<DiaryProject[]>): Promise<void> {
		if (Date.now() - this.allReconciledAt < RECONCILE_TTL_MS) return;
		this.allInFlight ??= this.scanAll(listProjects).finally(() => {
			this.allInFlight = undefined;
		});
		await this.allInFlight;
	}

	/**
	 * The last scan's unreadable files.
	 * @param projectPath One project's resolved path; omitted for every listed project.
	 * @returns Each file's project, project-relative path and reason.
	 */
	skipped(projectPath?: string): DiarySkippedFile[] {
		if (projectPath !== undefined)
			return this.skippedByProject.get(projectKey(projectPath)) ?? [];
		return [...this.skippedByProject.values()].flat();
	}

	private async scan(key: string, projectPath: string, projectName: string): Promise<void> {
		try {
			const skipped = await this.scanAndStore(projectPath, projectName);
			this.skippedByProject.set(
				key,
				skipped.map(({ error, path }) => ({
					path: relative(projectPath, path).replaceAll('\\', '/'),
					project: projectName,
					reason: error,
				})),
			);
			this.reconciledAt.set(key, Date.now());
		} finally {
			this.inFlight.delete(key);
		}
	}

	private async scanAll(listProjects: () => Promise<DiaryProject[]>): Promise<void> {
		const projects = await listProjects();
		for (const { name, path } of projects) await this.project(path, name);
		const listed = new Set(projects.map(({ path }) => projectKey(path)));
		for (const key of [...this.skippedByProject.keys()]) {
			if (!listed.has(key)) {
				this.skippedByProject.delete(key);
				this.reconciledAt.delete(key);
			}
		}
		this.allReconciledAt = Date.now();
	}
}
