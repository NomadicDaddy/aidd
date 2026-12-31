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

/** A run of tests; its log is missing when none was kept. */
const testRun = z.strictObject({ log: file.optional(), name: text, result: text });

/** Why the work changed another record. What it changed, aidd reads itself (record-changes.ts). */
const recordNote = z.strictObject({ record: text, why: text });

/** Something a person has to do once the work has landed. */
const afterLanding = z.strictObject({
	/** What happens if nobody does it. */
	otherwise: text,
	todo: text,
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
	afterLanding: z.array(afterLanding).default([]),
	/** One for each point sent back; none in a first round. */
	answers: z.array(answer).default([]),
	built: z.array(text).min(1).max(8),
	criteria: z.array(criterion),
	findings: z.array(finding),
	/** One for each record aidd names as changed. */
	recordNotes: z.array(recordNote).default([]),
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
