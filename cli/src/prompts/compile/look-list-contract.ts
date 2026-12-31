// How the last step of a session that holds its work hands back what a person has to look at. The
// form is shared/src/runs/look-list.ts; a list that doesn't fit it is refused whole.

const example = {
	answers: [],
	built: ['Copying a file with one click'],
	criteria: [
		{
			number: 1,
			record: 'copy-files',
			result: 'met',
			title: 'The copy holds the same content',
		},
		{
			number: 2,
			pictures: ['.aidd/reports/evidence/copy-files/phone.png'],
			question: 'Is it clear on a phone which file is the copy?',
			record: 'copy-files',
			result: 'person',
			title: 'The copy is easy to recognize',
		},
		{
			number: 3,
			reason: 'The test for a full disk is missing.',
			record: 'copy-files',
			result: 'not-met',
			title: 'A full disk is reported',
		},
	],
	findings: [{ detail: 'Long names were cut off.', state: 'fixed', title: 'Long names' }],
	recordChanges: [],
	tests: [
		{
			log: '.aidd/reports/evidence/copy-files/tests.log',
			name: 'All tests',
			result: '1063 passed, 25 skipped, 0 failed',
		},
	],
	verdict: 'Copying works as asked; one case has no test.',
};

export const lookListContract = `## aidd RESULT CONTRACT

Hand the list back in exactly one final result marker, at the very end of your response, as one JSON object. The example shows its form; every value is made up:

\`\`\`text
AIDD_RESULT: ${JSON.stringify({ directiveCompleted: true, lookList: example })}
\`\`\`

- Use these fields and no others. All of them are required except \`pictures\`, \`question\`, \`reason\` and \`answers\`.
- \`criteria\`: every criterion named under "The held work", once and in that order. \`result\` is \`met\`, \`not-met\` (then \`reason\` is required) or \`person\` (then \`question\` is required).
- \`findings\`: \`state\` is \`fixed\` or \`open\`.
- \`built\`: one to eight short points.
- \`recordChanges\`: \`record\`, \`field\`, \`before\` and \`after\`, for each change to an existing record other than the completion of the records above: a changed field in \`/.aidd/features\`, and a changed milestone or place in \`/.aidd/roadmap.json\`, with \`milestone\` or \`order\` as its \`field\`.
- \`answers\`: an empty list.
- Pictures and logs are existing files under \`.aidd/reports/evidence/\`, written from the project root with \`/\`.

aidd checks the list and saves it. A list that leaves out a criterion or names a file that isn't there is not shown to anyone, so never invent a file. Write no file yourself, and change nothing: this is a read-only step.

If you can't make the list, emit this instead:

\`\`\`text
AIDD_RESULT: {"directiveCompleted":false,"reason":"<why there is no list>"}
\`\`\`
`;
