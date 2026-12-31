// A person's answers to the points of one version of held work. They stay in this browser: nothing
// is sent, and another version of the work starts without them.

export interface PointAnswer {
	text: string;
	verdict: 'good' | 'wrong';
}

export interface LookAnswers {
	/** "Done" was pressed on what had to be done after landing. */
	afterLandingDone: boolean;
	/** Points in the person's own words. */
	extra: string[];
	points: Record<string, PointAnswer>;
}

export const NO_ANSWERS: LookAnswers = { afterLandingDone: false, extra: [], points: {} };

function keyOf(sessionId: string, head: string): string {
	return `aidd-look:${sessionId}:${head}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPointAnswer(value: unknown): value is PointAnswer {
	if (!isRecord(value) || typeof value['text'] !== 'string') return false;
	return value['verdict'] === 'good' || value['verdict'] === 'wrong';
}

function isLookAnswers(value: unknown): value is LookAnswers {
	if (!isRecord(value) || !isRecord(value['points']) || !Array.isArray(value['extra']))
		return false;
	return (
		typeof value['afterLandingDone'] === 'boolean' &&
		value['extra'].every((text) => typeof text === 'string') &&
		Object.values(value['points']).every(isPointAnswer)
	);
}

/** The answers this browser keeps for this version; none when it has none it can read. */
export function readAnswers(sessionId: string, head: string): LookAnswers {
	try {
		const kept: unknown = JSON.parse(localStorage.getItem(keyOf(sessionId, head)) ?? 'null');
		return isLookAnswers(kept) ? kept : NO_ANSWERS;
	} catch {
		return NO_ANSWERS;
	}
}

/** Keep the answers in this browser. False when its storage is full or blocked. */
export function keepAnswers(sessionId: string, head: string, answers: LookAnswers): boolean {
	try {
		localStorage.setItem(keyOf(sessionId, head), JSON.stringify(answers));
		return true;
	} catch {
		return false;
	}
}

/** Choose a verdict, change it, or take it back by choosing it again. A text stays with its point. */
export function withVerdict(
	answers: LookAnswers,
	id: string,
	verdict: 'good' | 'wrong',
	prefill: string,
): LookAnswers {
	const { [id]: before, ...others } = answers.points;
	if (before?.verdict === verdict) return { ...answers, points: others };
	const text = before?.text ?? (verdict === 'wrong' ? prefill : '');
	return { ...answers, points: { ...others, [id]: { text, verdict } } };
}

export function withText(answers: LookAnswers, id: string, text: string): LookAnswers {
	return { ...answers, points: { ...answers.points, [id]: { text, verdict: 'wrong' } } };
}

function plural(count: number, one: string): string {
	return `${count} ${count === 1 ? one : `${one}s`}`;
}

/** The line that says how far the person has come. */
export function progressLine(answers: LookAnswers, ids: readonly string[]): string {
	const given = ids.flatMap((id) => answers.points[id] ?? []);
	const wrong = given.filter(({ verdict }) => verdict === 'wrong');
	if (wrong.some(({ text }) => text.trim() === '')) return 'Write what is wrong';
	const written = wrong.length + answers.extra.filter((text) => text.trim() !== '').length;
	const left = ids.length - given.length;
	const parts = [
		...(written > 0 ? [`${plural(written, 'point')} written`] : []),
		...(left > 0 ? [`${left} of ${ids.length} left to look at`] : []),
	];
	return parts.length === 0 ? 'Everything is good' : parts.join(', ');
}
