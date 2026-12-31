import { useState } from 'react';

import { keepAnswers, type LookAnswers, readAnswers } from '../lib/lookAnswers.ts';

/** The answers to one version of a session's work, and whether this browser keeps them. */
export function useLookAnswers(sessionId: string, head: string) {
	const [answers, setAnswers] = useState(() => readAnswers(sessionId, head));
	const [kept, setKept] = useState(true);
	const change = (next: LookAnswers): void => {
		setAnswers(next);
		setKept(keepAnswers(sessionId, head, next));
	};
	return { answers, change, kept };
}
