import { parkedWorkMarker } from './outcome.ts';

// Reads back what a coding or setup run wrote into its summary when it parked a record
// (cli/src/modes/coding.ts and coding/phase-result.ts). The runs table has no other field for it.

/** A record a run parked, and the run's own words for why. */
export interface ParkedRecord {
	id: string;
	reason: string;
}

const PARKED_IDS = new RegExp(
	`${parkedWorkMarker} ([^;]*?) (?:was parked, not completed|awaits approval)`,
	'gu',
);

const NO_REASON = 'the run gave no reason';

function escaped(text: string): string {
	return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function parkReason(summary: string, id: string): string {
	const name = escaped(id);
	const shapes = [
		new RegExp(`declared ${name} parked: (.+?); ?\\d+ incomplete feature`, 'su'),
		new RegExp(`parked ${name}(?: as waiting_approval)? \\((.+?)\\);`, 'su'),
		new RegExp(`parked on a decision \\((.+?)\\); ${parkedWorkMarker}`, 'su'),
		/completion marker ignored: (.+?); \d+ incomplete feature/su,
	];
	for (const shape of shapes) {
		const reason = shape.exec(summary)?.[1]?.trim();
		if (reason) return reason;
	}
	return NO_REASON;
}

/**
 * The records a run parked, in the order its summary names them.
 * @param summary The run's closing summary.
 * @returns One entry per record; none for a run that parked nothing.
 */
export function parkedRecords(summary: null | string | undefined): ParkedRecord[] {
	const text = summary ?? '';
	const ids = [...text.matchAll(PARKED_IDS)].flatMap((match) =>
		(match[1] ?? '').split(',').map((id) => id.trim()),
	);
	return [...new Set(ids)]
		.filter((id) => id !== '')
		.map((id) => ({ id, reason: parkReason(text, id) }));
}

/** The summary text that names a parked record, as {@link parkedRecords} reads it back. */
export function parkedWorkNote(id: string): string {
	return `${parkedWorkMarker} ${id} was parked, not completed`;
}
