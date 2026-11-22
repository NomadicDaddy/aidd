import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { canonicalProjectPath } from '../../paths.ts';
import { samePath } from '../project/discovery.ts';

/**
 * The working directory of a scheduled task with no project: `<web data dir>/scheduled-no-project`.
 *
 * Such a task (the daily news digest, the log review) reads and writes across the fleet by absolute
 * paths and belongs to no project. It used to run from the applications root, where a run scaffolds
 * `.aidd/` and the bare-root guard refuses a root without one, so it failed once that folder was
 * gone (remediation-20261122-no-project-scheduled-task-refused-at-the-root). It now has aidd's own
 * directory, like Director's data/director, separate from it so the two runs' records never mix.
 *
 * The path comes only from web.dataDir, never from a request or a task field. It is not a
 * configured project root, and resolveProjectPath recognises it by this exact path before any
 * root check, so it works however web.allowedRoots is set.
 * @param dataDir The resolved web data directory.
 * @returns The absolute no-project directory.
 */
export function scheduledNoProjectPath(dataDir: string): string {
	return resolve(join(dataDir, 'scheduled-no-project'));
}

/**
 * The no-project directory when `path` names exactly it, created on first use, since the CLI
 * refuses a directory that does not exist; null for every other path, which the caller checks.
 * @param dataDir The resolved web data directory.
 * @param path A project directory as a launch named it.
 * @returns The canonical no-project directory, or null when `path` is any other directory.
 */
export async function ownNoProjectDir(dataDir: string, path: string): Promise<null | string> {
	const dir = scheduledNoProjectPath(dataDir);
	if (!samePath(resolve(path), dir)) return null;
	await mkdir(dir, { recursive: true });
	return canonicalProjectPath(dir);
}
