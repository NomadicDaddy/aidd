import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A gap journal path for a test whose telemetry never shuts down or fails a marker write. Its
 * folder doesn't exist, so reads find nothing and nothing is left behind; an append there fails
 * and is logged, as the both-stores-failed residual.
 * @returns The path.
 */
export function unusedJournalPath(): string {
	return join(tmpdir(), 'aidd-no-gap-journal', randomUUID(), 'telemetry-gaps.journal');
}
