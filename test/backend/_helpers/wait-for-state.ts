import { setDefaultTimeout } from 'bun:test';

/**
 * How long a wait may go on before it fails. It is never the expected way for a wait to end: the
 * longest single wait in the files that use it takes 4.1s alone, so this is over 14 times that.
 */
export const STATE_WAIT_BACKSTOP_MS = 60_000;

/**
 * Per-test ceiling for a file whose tests wait on real child processes. The slowest takes 7.1s
 * alone, and the runner's 15s default leaves a loaded machine only about twice that. It sits above
 * the backstop so a stuck wait reports itself before the test is killed.
 */
export const LOADED_TEST_CEILING_MS = 150_000;

/** Raises the per-test ceiling for the calling test file only; other files keep the default. */
export function allowLoadedMachine(): void {
	setDefaultTimeout(LOADED_TEST_CEILING_MS);
}

/**
 * Reads a state until it is the awaited one. If the backstop runs out, the error names what was
 * awaited and the last state read.
 * @param input What to wait for.
 * @param input.awaiting Names the awaited state in the error.
 * @param input.backstopMs How long to wait before failing.
 * @param input.describe Renders the last state read for the error.
 * @param input.done Whether a state is the awaited one.
 * @param input.read Reads the current state.
 * @returns The state that satisfied `done`.
 */
export async function waitForState<T>(input: {
	awaiting: string;
	backstopMs?: number;
	describe: (state: T) => string;
	done: (state: T) => boolean;
	read: () => Promise<T> | T;
}): Promise<T> {
	const backstopMs = input.backstopMs ?? STATE_WAIT_BACKSTOP_MS;
	const startedAt = performance.now();
	for (;;) {
		const state = await input.read();
		if (input.done(state)) return state;
		const waitedMs = Math.round(performance.now() - startedAt);
		if (waitedMs >= backstopMs) {
			throw new Error(
				`Waited ${waitedMs} ms for ${input.awaiting}; last seen: ${input.describe(state)}`,
			);
		}
		await Bun.sleep(25);
	}
}
