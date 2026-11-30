import type { Stats } from 'node:fs';

import { EXECUTION_HISTORY_MAX_AGE_MS } from 'aidd-shared/retention';
import { and, eq, inArray, isNull, lt, notExists, notInArray, or, type SQL } from 'drizzle-orm';
import { lstat, readdir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';

import {
	directorChatSessions,
	directorCycles,
	scheduledTaskExecutions,
	suggestions,
} from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { chatSessionHolds, type ChatSessionHolds } from '../director/chatSessionHolds.ts';

export interface DirectorRetentionResult {
	chatSessions: number;
	cycleFiles: number;
	cycles: number;
	scheduledExecutions: number;
}

export interface DirectorRetentionDeps {
	holds: ChatSessionHolds;
	/** lstat: inspects an entry without following a link. */
	inspect: (path: string) => Promise<Stats>;
	list: (dir: string) => Promise<string[]>;
	removeFile: (path: string) => Promise<void>;
}

const defaultDeps: DirectorRetentionDeps = {
	holds: chatSessionHolds,
	inspect: async (path) => await lstat(path),
	list: async (dir) => await readdir(dir),
	removeFile: async (path) => await rm(path),
};

// What a cycle leaves in <dataDir>/director: cyclePersistence.ts cycleArtifactPaths and
// agentInput.ts agentInputPaths. Input pages are padded to three digits but have no cap.
const CYCLE_FILE_SUFFIXES = new Set([
	'-context.json',
	'-fleet-summary.json',
	'-input-check.json',
	'-input-index.txt',
	'-output.json',
]);
const INPUT_PAGE = /^-input-\d{3,}\.txt$/;
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function isCycleFile(name: string, cycleId: string): boolean {
	if (!name.startsWith(cycleId)) return false;
	const suffix = name.slice(cycleId.length);
	return CYCLE_FILE_SUFFIXES.has(suffix) || INPUT_PAGE.test(suffix);
}

function isNotFound(err: unknown): boolean {
	return typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT';
}

function isInside(parent: string, candidate: string): boolean {
	const relation = relative(parent, candidate);
	return relation !== '' && !relation.startsWith('..') && !isAbsolute(relation);
}

/**
 * The director folder, only when it is a real folder whose real path lies inside the data folder.
 * A link or junction there is refused, so no file is removed through it.
 * @param dataDir The panel's data folder.
 * @param inspect Inspects the folder without following a link.
 * @returns The folder's real path, or why there is none to use. Rejects when it can't be read.
 */
async function directorRoot(
	dataDir: string,
	inspect: DirectorRetentionDeps['inspect'],
): Promise<{ kind: 'missing' } | { kind: 'ok'; path: string } | { kind: 'unsafe' }> {
	const root = join(dataDir, 'director');
	let info;
	try {
		info = await inspect(root);
	} catch (err) {
		if (isNotFound(err)) return { kind: 'missing' };
		throw err;
	}
	if (info.isSymbolicLink() || !info.isDirectory()) return { kind: 'unsafe' };
	const [realRoot, realData] = await Promise.all([realpath(root), realpath(dataDir)]);
	return isInside(realData, realRoot) ? { kind: 'ok', path: realRoot } : { kind: 'unsafe' };
}

// The director folder and its entries, or 'keep' when it is unsafe or can't be inspected or listed:
// then every expired cycle keeps its row this sweep, and the rest of the sweep carries on.
async function cycleFolder(
	dataDir: string,
	deps: DirectorRetentionDeps,
): Promise<{ kind: 'keep' } | { kind: 'missing' } | { kind: 'ok'; names: string[]; path: string }> {
	try {
		const root = await directorRoot(dataDir, deps.inspect);
		switch (root.kind) {
			case 'missing':
				return root;
			case 'ok':
				return { ...root, names: await deps.list(root.path) };
			case 'unsafe':
				webLogger.warn(
					{ dataDir },
					'Director folder is a link or outside the data folder; cycles kept',
				);
		}
	} catch (err) {
		webLogger.warn({ dataDir, err }, 'Director folder could not be read; expired cycles kept');
	}
	return { kind: 'keep' };
}

// Remove each cycle's regular files. A cycle is cleared only when none of its files failed to go,
// so a failed removal keeps its row (and its remaining files) for the next sweep. A link or folder
// bearing a cycle file's name is not one aidd wrote: it is left in place and does not hold the row.
async function removeCycleFiles(
	root: string,
	names: readonly string[],
	cycleIds: readonly string[],
	deps: DirectorRetentionDeps,
): Promise<{ cleared: string[]; removed: number }> {
	const cleared: string[] = [];
	let removed = 0;
	for (const cycleId of cycleIds) {
		if (!SAFE_ID.test(cycleId)) continue;
		const files = names.filter((entry) => isCycleFile(entry, cycleId)).sort();
		const result = await removeOneCycle(root, files, cycleId, deps);
		removed += result.removed;
		if (result.ok) cleared.push(cycleId);
	}
	return { cleared, removed };
}

// One cycle's files, stopping at the first that can't be inspected or removed; that cycle then
// keeps its row for the next sweep, and the other cycles carry on.
async function removeOneCycle(
	root: string,
	files: readonly string[],
	cycleId: string,
	deps: DirectorRetentionDeps,
): Promise<{ ok: boolean; removed: number }> {
	let removed = 0;
	for (const name of files) {
		const path = join(root, name);
		try {
			const info = await deps.inspect(path);
			if (!info.isFile()) {
				webLogger.warn({ cycleId, path }, 'Left a non-file entry named like a cycle file');
				continue;
			}
			await deps.removeFile(path);
			removed += 1;
		} catch (err) {
			if (isNotFound(err)) continue;
			webLogger.warn({ cycleId, err, path }, 'Could not remove an expired cycle file');
			return { ok: false, removed };
		}
	}
	return { ok: true, removed };
}

async function pruneChatSessions(
	db: WebDatabase,
	cutoff: number,
	holds: ChatSessionHolds,
): Promise<number> {
	const idle = await db
		.select({ id: directorChatSessions.id })
		.from(directorChatSessions)
		.where(lt(directorChatSessions.updatedAt, cutoff));
	const claimed = holds.claimForPrune(idle.map((row) => row.id));
	if (claimed.length === 0) return 0;
	try {
		const deleted = await db
			.delete(directorChatSessions)
			.where(
				and(
					inArray(directorChatSessions.id, claimed),
					lt(directorChatSessions.updatedAt, cutoff),
				),
			)
			.returning({ id: directorChatSessions.id });
		return deleted.length;
	} finally {
		holds.releasePrune(claimed);
	}
}

// Terminal and past the cutoff, with no auto-launch dispatch still owed and no suggestion launching.
function expiredCycle(db: WebDatabase, cutoff: number): SQL | undefined {
	return and(
		inArray(directorCycles.status, ['completed', 'failed']),
		lt(directorCycles.completedAt, cutoff),
		or(
			isNull(directorCycles.autoLaunchState),
			notInArray(directorCycles.autoLaunchState, ['pending', 'processing']),
		),
		notExists(
			db
				.select({ id: suggestions.id })
				.from(suggestions)
				.where(
					and(
						eq(suggestions.cycleId, directorCycles.id),
						eq(suggestions.status, 'launching'),
					),
				),
		),
	);
}

async function pruneCycles(
	db: WebDatabase,
	dataDir: string,
	cutoff: number,
	deps: DirectorRetentionDeps,
): Promise<{ cycleFiles: number; cycles: number }> {
	const expired = await db
		.select({ id: directorCycles.id })
		.from(directorCycles)
		.where(expiredCycle(db, cutoff));
	if (expired.length === 0) return { cycleFiles: 0, cycles: 0 };
	const folder = await cycleFolder(dataDir, deps);
	if (folder.kind === 'keep') return { cycleFiles: 0, cycles: 0 };
	const ids = expired.map((row) => row.id);
	const { cleared, removed } =
		folder.kind === 'missing'
			? { cleared: ids, removed: 0 }
			: await removeCycleFiles(folder.path, folder.names, ids, deps);
	if (cleared.length === 0) return { cycleFiles: removed, cycles: 0 };
	const deleted = await db
		.delete(directorCycles)
		.where(and(inArray(directorCycles.id, cleared), expiredCycle(db, cutoff)))
		.returning({ id: directorCycles.id });
	return { cycleFiles: removed, cycles: deleted.length };
}

/**
 * Apply the execution-history retention policy to Director and scheduled-task history: chat
 * sessions idle past the cutoff (never one a chat turn or cycle holds), terminal cycles with their
 * suggestions and files (files first, so a failed removal keeps the row to retry), and terminal
 * scheduled occurrences. Repeat-safe; every foreign key involved is cascade or set-null.
 * @param db Database whose Director and scheduled history is pruned.
 * @param dataDir Root holding the director folder.
 * @param now Current time used for the cutoff.
 * @param deps The session-hold registry and the file inspector, lister and remover.
 * @returns Counts of what was removed.
 */
export async function pruneDirectorHistory(
	db: WebDatabase,
	dataDir: string,
	now: number,
	deps: DirectorRetentionDeps = defaultDeps,
): Promise<DirectorRetentionResult> {
	const cutoff = now - EXECUTION_HISTORY_MAX_AGE_MS;
	const chatSessions = await pruneChatSessions(db, cutoff, deps.holds);
	const { cycleFiles, cycles } = await pruneCycles(db, dataDir, cutoff, deps);
	const executions = await db
		.delete(scheduledTaskExecutions)
		.where(
			and(
				inArray(scheduledTaskExecutions.status, [
					'completed',
					'completed_with_failures',
					'failed',
					'skipped',
				]),
				lt(scheduledTaskExecutions.completedAt, cutoff),
			),
		)
		.returning({ id: scheduledTaskExecutions.id });
	return { chatSessions, cycleFiles, cycles, scheduledExecutions: executions.length };
}
