import type { ParsedArgs } from 'aidd-shared/args/parse';

import { checkNamedRecord, namedRecord } from 'aidd-shared/metadata/record-refusal';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { selectMode } from 'aidd-shared/plan/select-mode';

import { RecordRefusedError } from '../errors.ts';

/**
 * The one record a launch names, by its feature or by a literal `id` filter.
 * @param launch The launch's own fields, or its flags.
 * @returns The name as given.
 */
export function launchedRecord(
	launch: Pick<ParsedArgs, 'feature' | 'filterBy' | 'filterValue'>,
): string | undefined {
	const { feature, filterBy, filterValue } = launch;
	const filters = filterBy && filterValue ? [{ field: filterBy, value: filterValue }] : [];
	return namedRecord({ feature, filters });
}

/**
 * Refuses a launch whose named record can't be built now. It reads the records as they are on disk
 * and writes nothing.
 * @param projectDir The project.
 * @param name The record, by id or by directory.
 * @throws {RecordRefusedError} With the reason in one sentence.
 */
export async function refuseUnbuildableRecord(projectDir: string, name: string): Promise<void> {
	const { refusal } = await checkNamedRecord(new FileAiddStore(projectDir), name);
	if (refusal !== undefined) throw new RecordRefusedError(refusal.sentence, name);
}

/**
 * Refuses a single run that names a record it couldn't build. The run's own flags decide, additional
 * args included, so a run that won't select a record (an audit, a validation, a directive) is never
 * asked about one.
 * @param projectDir The project.
 * @param args The run's flags as the CLI will read them.
 * @throws {RecordRefusedError} When the named record can't be built.
 */
export async function refuseUnbuildableRun(projectDir: string, args: ParsedArgs): Promise<void> {
	if (selectMode(args) !== 'coding') return;
	const name = launchedRecord(args);
	if (name !== undefined) await refuseUnbuildableRecord(projectDir, name);
}
