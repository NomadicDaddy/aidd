// What there is to look at in held work: the list the last step of a held session hands back. The
// agent that writes it changes nothing; aidd checks it (look-list-check.ts) and saves it. This is
// its form, and nothing in it is trusted to be true: a page shows it as what the review says.

import { z } from 'zod';

/** The skill whose read-only run hands the list back. */
export const LOOK_LIST_SKILL = 'look-list';

const text = z.string().trim().min(1);
/** A file of evidence, from the project root and written with `/`. */
const file = z.string().trim().min(1);
const files = z.array(file).default([]);

/** One criterion of a record the session completed, in the words a person needs to judge it. */
const criterion = z
	.strictObject({
		/** Its number in the record's spec. */
		number: z.int().min(0),
		pictures: files,
		/** What the person is asked; only for one a person has to judge. */
		question: text.optional(),
		/** Why it isn't met. */
		reason: text.optional(),
		/** The record's id. */
		record: text,
		result: z.enum(['met', 'not-met', 'person']),
		title: text,
	})
	.refine(({ question, result }) => result !== 'person' || question !== undefined, {
		message: 'needs a question, because a person has to judge it',
	})
	.refine(({ reason, result }) => result !== 'not-met' || reason !== undefined, {
		message: 'needs a reason, because it is not met',
	});

const finding = z.strictObject({
	detail: text,
	pictures: files,
	state: z.enum(['fixed', 'open']),
	title: text,
});

const testRun = z.strictObject({ log: file, name: text, result: text });

/** A change to the project's records that isn't the task's own completion or a new task. */
const recordChange = z.strictObject({
	after: z.string(),
	before: z.string(),
	field: text,
	record: text,
});

/** What became of one point a person sent back. */
const answer = z
	.strictObject({
		/** What was changed for it; missing when nothing was. */
		changed: text.optional(),
		evidence: files,
		/** The id the point was sent with. */
		id: text,
		/** Why nothing was changed. */
		reason: text.optional(),
	})
	.refine(({ changed, reason }) => (changed === undefined) !== (reason === undefined), {
		message: 'needs either what was changed or why nothing was',
	})
	.refine(({ changed, evidence }) => changed === undefined || evidence.length > 0, {
		message: 'needs a picture or log that shows the change',
	});

const lookListSchema = z.strictObject({
	/** One for each point sent back; none in a first round. */
	answers: z.array(answer).default([]),
	built: z.array(text).min(1).max(8),
	criteria: z.array(criterion),
	findings: z.array(finding),
	recordChanges: z.array(recordChange),
	tests: z.array(testRun),
	/** The whole result in one sentence. */
	verdict: text,
});

export type LookList = z.infer<typeof lookListSchema>;

export type LookListRead =
	{ kind: 'faulty'; problems: string[] } | { kind: 'list'; list: LookList };

/** The list in a value an agent handed back, or everything that is wrong with its form. */
export function parseLookList(value: unknown): LookListRead {
	const parsed = lookListSchema.safeParse(value);
	if (parsed.success) return { kind: 'list', list: parsed.data };
	const problems = parsed.error.issues.map(({ message, path }) =>
		[path.join('.'), message].filter(Boolean).join(': '),
	);
	return { kind: 'faulty', problems };
}
