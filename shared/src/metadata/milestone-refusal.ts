/**
 * Why a named record in a later milestone isn't built, in one sentence.
 * @param record The record's directory.
 * @param milestone The record's milestone.
 * @param open The milestone that still holds open work.
 * @returns The sentence.
 */
export function laterMilestoneSentence(record: string, milestone: string, open: string): string {
	return `Record '${record}' belongs to milestone ${milestone}, and ${open} is still open.`;
}

/**
 * Whether a run's summary is {@link laterMilestoneSentence}, for the run history, which has only the
 * summary to go by.
 * @param summary The run's summary.
 * @returns True when the run ended because its record belongs to a later milestone.
 */
export function isLaterMilestoneSentence(summary: null | string | undefined): boolean {
	return /^Record '[^']+' belongs to milestone .+, and .+ is still open\./u.test(summary ?? '');
}
