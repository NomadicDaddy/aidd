// A person's answers to the points of one version of held work. They stay in this browser: nothing
// is sent, and another version of the work starts without them.

export type Verdict = 'good' | 'wrong';

export interface PointAnswer {
	/** Kept through every change of the verdict, so a second press never loses what was typed. */
	text: string;
	/** Null once it was taken back: the point is open again. */
	verdict: null | Verdict;
}

export interface LookAnswers {
	/** "Done" was pressed on what had to be done after landing. */
	afterLandingDone: boolean;
	/** Points in the person's own words. */
	extra: string[];
	points: Record<string, PointAnswer>;
}

export const NO_ANSWERS: LookAnswers = { afterLandingDone: false, extra: [], points: {} };

/** Names one version of one session's work. Two sessions can stand at the same commit. */
export function versionKey(sessionId: string, head: string): string {
	return `aidd-look:${sessionId}:${head}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPointAnswer(value: unknown): value is PointAnswer {
	if (!isRecord(value) || typeof value['text'] !== 'string') return false;
	return [null, 'good', 'wrong'].some((verdict) => verdict === value['verdict']);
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
		const kept: unknown = JSON.parse(
			localStorage.getItem(versionKey(sessionId, head)) ?? 'null',
		);
		return isLookAnswers(kept) ? kept : NO_ANSWERS;
	} catch {
		return NO_ANSWERS;
	}
}

/** What this browser still keeps of the person's answers to other versions of the same work. */
export function earlierAnswers(
	sessionId: string,
	head: string,
): { extra: string[]; points: ({ id: string } & PointAnswer)[] } {
	const prefix = versionKey(sessionId, '');
	const versions: LookAnswers[] = [];
	try {
		for (const key of Object.keys(localStorage)) {
			if (key.startsWith(prefix) && key !== versionKey(sessionId, head))
				versions.push(readAnswers(sessionId, key.slice(prefix.length)));
		}
	} catch {
		// A browser that refuses its storage kept nothing.
	}
	return {
		extra: versions.flatMap(({ extra }) => extra).filter((text) => text.trim() !== ''),
		points: versions
			.flatMap(({ points }) => Object.entries(points))
			.map(([id, answer]) => ({ id, ...answer }))
			.filter(({ text, verdict }) => verdict !== null || text.trim() !== ''),
	};
}

/** Stands for the version where nothing was built yet, so that no work names the answers. */
export const NOTHING_BUILT = 'nothing-built';

/** Forget the answers to a version once its points were sent. */
export function dropAnswers(sessionId: string, head: null | string): void {
	try {
		localStorage.removeItem(versionKey(sessionId, head ?? NOTHING_BUILT));
	} catch {
		// A browser that refuses its storage kept nothing.
	}
}

/** Keep the answers in this browser. False when its storage is full or blocked. */
export function keepAnswers(sessionId: string, head: string, answers: LookAnswers): boolean {
	try {
		localStorage.setItem(versionKey(sessionId, head), JSON.stringify(answers));
		return true;
	} catch {
		return false;
	}
}

/** Choose a verdict, change it, or take it back by choosing it again. A text stays with its point. */
export function withVerdict(
	answers: LookAnswers,
	id: string,
	verdict: Verdict,
	prefill: string,
): LookAnswers {
	const { text: typed = '', verdict: before } = answers.points[id] ?? {};
	const next = before === verdict ? null : verdict;
	const text = next === 'wrong' && typed === '' ? prefill : typed;
	return { ...answers, points: { ...answers.points, [id]: { text, verdict: next } } };
}

export function withText(answers: LookAnswers, id: string, text: string): LookAnswers {
	return { ...answers, points: { ...answers.points, [id]: { text, verdict: 'wrong' } } };
}

function plural(count: number, one: string): string {
	return `${count} ${count === 1 ? one : `${one}s`}`;
}

/** Whether a point has a verdict. */
export function isAnswered({ points }: LookAnswers, id: string): boolean {
	return (points[id]?.verdict ?? null) !== null;
}

/** The line that says how far the person has come. */
export function progressLine(answers: LookAnswers, ids: readonly string[]): string {
	const given = ids
		.filter((id) => isAnswered(answers, id))
		.flatMap((id) => answers.points[id] ?? []);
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
