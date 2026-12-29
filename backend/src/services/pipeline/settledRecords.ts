import { isFeatureParked } from 'aidd-shared/metadata/features/statuses';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { webLogger } from '../../logger.ts';

/** The names, by directory and by id, of a project's records that wait for somebody; undefined when
 * the records couldn't be read. */
type WaitingNames = ReadonlySet<string> | undefined;

async function readWaitingNames(projectPath: string): Promise<WaitingNames> {
	try {
		const features = await new FileAiddStore(projectPath).listFeatures({ includeAudit: true });
		return new Set(
			features.filter(isFeatureParked).flatMap(({ directory, id }) => [directory ?? id, id]),
		);
	} catch (err) {
		webLogger.warn({ err, projectPath }, 'settledRecords: records could not be read');
		return undefined;
	}
}

/**
 * Tells which records that runs parked wait for nobody anymore: opened again, set aside, completed
 * or removed since. It reads each project's records once, and only when a run parked one. When they
 * can't be read, none counts as settled, so nothing that may still wait is hidden.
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
