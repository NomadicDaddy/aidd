import { eq } from 'drizzle-orm';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';

import { scheduledTaskExecutions } from '../../db/schema.ts';
import { assertAllowedPath, canonicalProjectPath } from '../../paths.ts';
import { ensureOwnRepository } from './noProjectRepository.ts';

/**
 * The working directory of a scheduled task with no project: `<web data dir>/scheduled-no-project`.
 *
 * Such a task (the daily news digest, the log review) reads and writes across the fleet by absolute
 * paths and belongs to no project. It used to run from the applications root, where a run scaffolds
 * `.aidd/` and the bare-root guard refuses a root without one, so it failed once that folder was
 * gone (scheduled-tasks, final block #13 and #16). It now has aidd's own
 * directory, like Director's data/director, separate from it so the two runs' records never mix.
 * The path comes only from web.dataDir, never from a request or a task field.
 * @param dataDir The resolved web data directory.
 * @returns The absolute no-project directory.
 */
export function scheduledNoProjectPath(dataDir: string): string {
	return resolve(join(dataDir, 'scheduled-no-project'));
}

/**
 * The directory a launch works in when the scheduler started it for an occurrence with no project,
 * created on first use since the CLI refuses a directory that does not exist; null for every other
 * launch, which resolves and checks its project directory as usual.
 *
 * The exception rests on server-side context only. `executionId` comes from launch options and
 * session rows that dispatch writes, never from a request body, and it must name an execution
 * whose recorded project scope is none, so an id that names a project-scoped occurrence, or none
 * at all, gets nothing. The shared project resolver is untouched, and so is every caller of it.
 * The directory must also stay inside the data directory where the filesystem leads, checked by
 * the shared real-path guard on every call: canonicalProjectPath fixes only the spelling, so a
 * junction or link put at that path would otherwise send runs and shell steps anywhere. It is also
 * made and kept its own Git repository on every call (noProjectRepository.ts), so a run's Git work
 * never reaches a checkout the data directory sits in.
 * @param db The web database.
 * @param dataDir The resolved web data directory.
 * @param executionId The scheduled execution the launch belongs to, when the server set one.
 * @returns The canonical no-project directory, or null when this is not such a launch.
 * @throws {HttpError} When the directory leads outside the data directory through a link.
 * @throws {Error} When the directory is not, and cannot be made, its own Git repository.
 */
export async function scheduledNoProjectDirFor(
	db: WebDatabase,
	dataDir: string,
	executionId: null | string | undefined,
): Promise<null | string> {
	if (!executionId) return null;
	const [execution] = await db
		.select({ projectScope: scheduledTaskExecutions.projectScope })
		.from(scheduledTaskExecutions)
		.where(eq(scheduledTaskExecutions.id, executionId))
		.limit(1);
	if (execution?.projectScope !== 'none') return null;
	// Contained before it is made, so a link at this path leading out of the data directory, dangling
	// or not, is refused without its target being created; checked again once it exists.
	const dir = assertAllowedPath([dataDir], scheduledNoProjectPath(dataDir));
	await mkdir(dir, { recursive: true });
	const own = canonicalProjectPath(assertAllowedPath([dataDir], dir));
	await ensureOwnRepository(own);
	return own;
}

/**
 * The boundary a native no-project run's tools work within: the applications root, which the run
 * reads and writes across by design (remediation-20261216-native-no-project-run-reaches-fleet).
 * Its working directory stays the no-project folder, and git outside that folder's own repository
 * may only read (shared shell-policy-git-elsewhere.ts), so #65722 stays closed.
 * @param noProjectDir The launch's no-project directory, or null for every other launch.
 * @param applicationsRoot The configured applications root, when there is one.
 * @returns The root, or undefined when this is not such a launch, no root is configured, or the
 * root does not contain the folder; the run's own directory then stays its boundary.
 */
export function scheduledNoProjectWorkspaceRoot(
	noProjectDir: null | string,
	applicationsRoot: string | undefined,
): string | undefined {
	if (noProjectDir === null || !applicationsRoot) return undefined;
	const root = canonicalProjectPath(applicationsRoot);
	const rel = relative(root, noProjectDir);
	return rel.startsWith('..') || isAbsolute(rel) ? undefined : root;
}
