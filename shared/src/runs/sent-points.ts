// What a person wrote after a look at held work. This is its form; sent-points-file.ts keeps it.

import { z } from 'zod';

const text = z.string().trim().min(1);

const sentPoint = z.strictObject({
	/** A short number the agent answers with; the page's own id holds a whole title. */
	id: text,
	/** The point on the page it was written at. */
	point: text,
	/** What the person wrote. */
	text,
	title: text,
});

export const sentRound = z.strictObject({
	at: text,
	/** The version the person looked at; absent when the run asked before it had built anything. */
	head: text.optional(),
	/** The held run, or without held work the run that asked. */
	heldRun: text,
	points: z.array(sentPoint).min(1),
	session: text,
	/** What the person found good so far, named as the page names it, so that no later round asks it
	 * again. */
	settled: z.array(text).default([]),
	/** The tasks an answer is for when nothing was built for them yet. */
	tasks: z.array(text).optional(),
	/** The title of the one task all this is about, for the page while the session goes. */
	title: text.optional(),
});

export type SentPoint = z.infer<typeof sentPoint>;
export type SentRound = z.infer<typeof sentRound>;
