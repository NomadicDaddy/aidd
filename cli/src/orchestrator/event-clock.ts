import type { AgentEvent } from 'aidd-shared/backends/types';

// When each event of the transcript arrived. Backends report no times of their own, and the
// transcript is passed around as plain events, so the times are kept beside it.
const arrivals = new WeakMap<AgentEvent, number>();

/** Note an event's arrival; the event loop calls this as it appends to the transcript. */
export function stampEvent(event: AgentEvent, atMs: number = Date.now()): void {
	arrivals.set(event, atMs);
}

export function eventTime(event: AgentEvent): number | undefined {
	return arrivals.get(event);
}
