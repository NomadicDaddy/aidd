import { relative } from 'node:path';

// When the diary service re-reads a project's `.aidd/diary/` files, and what it last found it
// couldn't read (diary-frontmatter-parse-failure-is-reported). Each project is scanned at most once
// per TTL, whether the scan succeeds or fails. Reads that arrive while a scan is running wait for
// that scan rather than starting another or returning before it finishes, and a project's
// timestamp and diagnostics are published together when its scan ends, so every read inside the
// window sees the same snapshot. A scan that throws becomes one folder diagnostic for its project,
// so one unreadable project never takes the others down. The all-projects view reports only
// projects in the listing current at that read, whatever the TTL.

export const RECONCILE_TTL_MS = 15_000;

/** Where a whole project's diary folder couldn't be read, as its diagnostic row shows it. */
export const DIARY_FOLDER_PATH = '.aidd/diary/';

/**
 * A diary file, or a project's whole diary folder, that the last scan couldn't read: its project,
 * its project-relative path and why.
 */
export interface DiarySkippedFile {
	kind: 'file' | 'folder';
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

function foldersFirst(a: DiarySkippedFile, b: DiarySkippedFile): number {
	if (a.kind === b.kind) return 0;
	return a.kind === 'folder' ? -1 : 1;
}

export class DiaryReconciler {
	private allInFlight: Promise<void> | undefined;
	private allReconciledAt = 0;
	private readonly inFlight = new Map<string, Promise<void>>();
	private listed = new Set<string>();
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
	 * Take the current project listing, which scopes the all-projects diagnostics on every read,
	 * then reconcile every listed project unless that was done inside the TTL.
	 * @param listProjects Lists the projects inside the configured roots now.
	 */
	async all(listProjects: () => Promise<DiaryProject[]>): Promise<void> {
		const projects = await listProjects();
		this.listed = new Set(projects.map(({ path }) => projectKey(path)));
		if (Date.now() - this.allReconciledAt < RECONCILE_TTL_MS) return;
		this.allInFlight ??= this.scanAll(projects).finally(() => {
			this.allInFlight = undefined;
		});
		await this.allInFlight;
	}

	/**
	 * The last scan's unreadable files and folders, folders first.
	 * @param projectPath One project's resolved path; omitted for every currently listed project.
	 * @returns Each row's kind, project, project-relative path and reason.
	 */
	skipped(projectPath?: string): DiarySkippedFile[] {
		const rows =
			projectPath === undefined
				? [...this.skippedByProject]
						.filter(([key]) => this.listed.has(key))
						.flatMap(([, files]) => files)
				: (this.skippedByProject.get(projectKey(projectPath)) ?? []);
		return [...rows].sort(foldersFirst);
	}

	private async scan(key: string, projectPath: string, projectName: string): Promise<void> {
		try {
			const skipped = await this.scanAndStore(projectPath, projectName);
			this.skippedByProject.set(
				key,
				skipped.map(({ error, path }) => ({
					kind: 'file',
					path: relative(projectPath, path).replaceAll('\\', '/'),
					project: projectName,
					reason: error,
				})),
			);
		} catch (err) {
			this.skippedByProject.set(key, [
				{
					kind: 'folder',
					path: DIARY_FOLDER_PATH,
					project: projectName,
					reason: err instanceof Error ? err.message : String(err),
				},
			]);
		} finally {
			this.reconciledAt.set(key, Date.now());
			this.inFlight.delete(key);
		}
	}

	// A project missing from this listing keeps its snapshot, because its reconciledAt stays too:
	// dropping one without the other would leave its own Diary tab inside the TTL with nothing to
	// show (Roger, 3bb9e208). The all-projects view already hides it through `listed`.
	private async scanAll(projects: DiaryProject[]): Promise<void> {
		for (const { name, path } of projects) await this.project(path, name);
		this.allReconciledAt = Date.now();
	}
}
