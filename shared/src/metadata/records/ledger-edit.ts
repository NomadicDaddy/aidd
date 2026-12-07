import {
	type FindingLedgerEvent,
	findingLedgerEventKey,
	findingLedgerEventSchema,
} from '../findings-ledger.ts';
import { remediatedFindingEvent } from '../store/finding-lifecycle.ts';
import { asFeature } from './record-edit.ts';
import { LEDGER_FILE, type ProjectSnapshot } from './snapshot.ts';
import { type FileChange, type RawRecord } from './types.ts';

function ledgerEvents(text: string): FindingLedgerEvent[] {
	const events: FindingLedgerEvent[] = [];
	for (const line of text.split(/\r?\n/u)) {
		if (line.trim() === '') continue;
		try {
			events.push(findingLedgerEventSchema.parse(JSON.parse(line)));
		} catch {
			// The store skips a torn or hand-edited line the same way.
		}
	}
	return events;
}

/**
 * The ledger append the store makes when a fingerprinted finding completes for the first time,
 * as a whole-file change, so it publishes (or rolls back) with the record.
 */
export function ledgerChange(
	snapshot: ProjectSnapshot,
	directory: string,
	records: { next: RawRecord; previous: RawRecord },
	now: Date,
): FileChange[] {
	const text = snapshot.ledger?.toString('utf8') ?? '';
	const events = ledgerEvents(text);
	const input = remediatedFindingEvent(
		asFeature(records.previous, directory),
		asFeature(records.next, directory),
		directory,
		events,
	);
	if (input === undefined) return [];
	const event = findingLedgerEventSchema.parse({ at: now.toISOString(), ...input });
	if (events.some((entry) => findingLedgerEventKey(entry) === findingLedgerEventKey(event))) {
		return [];
	}
	const separator = text === '' || text.endsWith('\n') ? '' : '\n';
	return [
		{
			after: `${text}${separator}${JSON.stringify(event)}\n`,
			before: snapshot.ledger,
			path: LEDGER_FILE,
		},
	];
}
