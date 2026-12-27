import { spyOn } from 'bun:test';

/** A deadline no real call uses, so only the timers of the call under test are replaced. */
const MISSED_DEADLINE_MS = 7_654_321;

/**
 * Run `act` with its deadline already missed. A deadline of 0 or 1 ms is no substitute: git on
 * Linux often answers sooner.
 * @param act - The call under test, given the deadline to pass on.
 * @returns What the call returned.
 */
export async function pastDeadline<T>(act: (timeoutMs: number) => Promise<T>): Promise<T> {
	const realSetTimeout = globalThis.setTimeout;
	const expireAtOnce = (handler: () => void, ms?: number) => {
		if (ms !== MISSED_DEADLINE_MS) return realSetTimeout(handler, ms);
		queueMicrotask(handler);
		return realSetTimeout(() => undefined, 0);
	};
	const timers = spyOn(globalThis, 'setTimeout').mockImplementation(
		expireAtOnce as typeof setTimeout,
	);
	try {
		return await act(MISSED_DEADLINE_MS);
	} finally {
		timers.mockRestore();
	}
}
