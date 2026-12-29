import { isFeatureParked } from 'aidd-shared/metadata/features/statuses';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { readFeatureEntries } from 'aidd-shared/metadata/store/read-failures';
import { readdir } from 'node:fs/promises';

import { webLogger } from '../../logger.ts';

/** The names, by directory and by id, of a project's records that wait for somebody or that won't
 * load; undefined when the project's records couldn't be reached. */
type WaitingNames = ReadonlySet<string> | undefined;

async function readWaitingNames(projectPath: string): Promise<WaitingNames> {
	try {
		// A folder that can't be listed reads as an empty one below, so it is listed here first, which
		// fails for one that is missing and for one that is there and can't be read.
		await readdir(metadataPath(projectPath, 'features'));
		const store = new FileAiddStore(projectPath);
		const { failures, features } = await readFeatureEntries(store.metadataDir, (directory) =>
			store.readFeature(directory),
		);
		// A record that is there but won't load may still wait, so it counts as waiting.
		return new Set([
			...features
				.filter(isFeatureParked)
				.flatMap(({ directory, id }) => [directory ?? id, id]),
			...failures.map(({ directory }) => directory),
		]);
	} catch (err) {
		webLogger.warn({ err, projectPath }, 'settledRecords: records could not be read');
		return undefined;
	}
}

/**
 * Tells which records that runs parked wait for nobody anymore: opened again, set aside, completed
 * or removed since. It reads each project's records once, and only when a run parked one. A record
 * that won't load, or a project that can't be reached, settles none, so nothing that may still wait is hidden.
 * @returns A lookup from a project and the names its runs parked to the settled ones.
 */
export function settledRecordLookup(): (
	projectPath: string,
	names: readonly string[],
) => Promise<ReadonlySet<string>> {
	const byProject = new Map<string, Promise<WaitingNames>>();
	return async (projectPath, names) => {
		if (names.length === 0) return new Set();
		const read = byProject.get(projectPath) ?? readWaitingNames(projectPath);
		byProject.set(projectPath, read);
		const waiting = await read;
		return new Set(waiting === undefined ? [] : names.filter((name) => !waiting.has(name)));
	};
}
