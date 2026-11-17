/**
 * The bound every workspace search runs under: a finite deadline, and the caller's cancellation
 * when it gives one. Match and file-size limits bound a search's output, not the work it does: a
 * large tree with few matches can still be walked for as long as it takes, so the deadline bounds
 * the time (audit-agent-tool-sandbox-1792504387-search-tools-lack-execution-deadlines-and-glob-
 * ignores-cancellation).
 */

/** How long a grep or glob may run before it is stopped and reported as timed out. */
export const SEARCH_DEADLINE_MS = 300_000;

export type SearchStop = 'aborted' | 'timeout';

/**
 * Settles when the search must stop: on the signal's abort, or once `deadlineMs` passes. Release
 * it when the search ends, so neither the timer nor the listener outlives it.
 * @param signal - The caller's cancellation, when there is one.
 * @param deadlineMs - The search's deadline.
 * @returns Why the search stopped, once it must, and the release.
 */
export function searchStop(
	signal: AbortSignal | undefined,
	deadlineMs: number,
): { release: () => void; stopped: Promise<SearchStop> } {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let listener: (() => void) | undefined;
	const stopped = new Promise<SearchStop>((resolve) => {
		timer = setTimeout(() => resolve('timeout'), deadlineMs);
		if (signal?.aborted) {
			resolve('aborted');
			return;
		}
		listener = () => resolve('aborted');
		signal?.addEventListener('abort', listener, { once: true });
	});
	return {
		release: () => {
			clearTimeout(timer);
			if (listener) signal?.removeEventListener('abort', listener);
		},
		stopped,
	};
}
