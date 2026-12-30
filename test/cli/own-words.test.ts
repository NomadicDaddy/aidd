import type { AgentEvent } from 'aidd-shared/backends/types';

import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { detectBlockedVerificationAdmission } from '../../cli/src/modes/coding/verification.ts';
import { agentTexts } from '../../cli/src/orchestrator/details/own-words.ts';
import { asksUserDecisionInProse } from '../../cli/src/orchestrator/details/shared.ts';

// pipe_1798569615757_1d7b9f20 (2026-12-29): a coding run was parked, and the review after it stopped
// its pipeline, because each quoted the very sentences the two detectors look for.

const fixtures = join(import.meta.dir, '..', 'fixtures', 'quoted-words');
const ADMISSION = 'I could not verify the page.';
const QUESTION = 'Please confirm which layout you want.';

function said(chunk: string): AgentEvent[] {
	return [{ chunk, type: 'assistant_text' }];
}

const admits = (chunk: string) => detectBlockedVerificationAdmission(said(chunk));
const asks = (chunk: string) => asksUserDecisionInProse(said(chunk));

describe('the two final texts that stopped a finished run', () => {
	test.each(['coding-run-final-text.txt', 'review-run-final-text.txt'])(
		'%s neither admits nor asks anything',
		async (name) => {
			const text = await readFile(join(fixtures, name), 'utf8');
			expect(text).toContain('AIDD_RESULT:');
			expect(admits(text)).toBeUndefined();
			expect(asks(text)).toBe(false);
			// The same text still counts once the agent says it itself.
			expect(admits(`${text}\n\n${ADMISSION}`)?.excerpt).toBe(ADMISSION);
			expect(asks(`${text}\n\n${QUESTION}`)).toBe(true);
		},
	);
});

describe('quoted words are not the agent’s own', () => {
	const both = `${ADMISSION} ${QUESTION}`;
	test.each([
		['straight double marks', `- "${both}"`],
		['straight single marks', `The example '${both}' is one.`],
		['curly double marks', `The example “${both}” is one.`],
		['curly single marks', `The example ‘${both}’ is one.`],
		['marks inside emphasis', `Both read **"${both}"** before.`],
		['marks in a table cell', `|"${both}"|kept|`],
		['a contraction inside', `It read "It couldn't. ${both} That's all" before.`],
		['a quotation inside a quotation', `It read "He said "no". ${both}" before.`],
		[
			'a quotation over two lines',
			`It read "I could not verify the page.\n${QUESTION}" before.`,
		],
		['inline code', `The text \`${both}\` is matched.`],
		['inline code with a backtick', `The text \`\`a \` ${both}\`\` is matched.`],
		['a backtick fence', `Before:\n\n\`\`\`text\n${both}\n\`\`\`\n\nAfter.`],
		['a tilde fence', `~~~\n${both}\n~~~`],
		['a longer fence', `\`\`\`\`md\n\`\`\`\n${both}\n\`\`\`\n\`\`\`\``],
		['a fence in a list item', `- \`\`\`text\n  ${both}\n  \`\`\``],
		['a block quote', `The user wrote:\n\n> ${ADMISSION}\n> ${QUESTION}`],
		['a block quote in a list item', `- > ${both}`],
		['a block quote with a label further down', `> He wrote:\n> **Note:** ${both}`],
		['a block quote after a note', `> **Note:** none.\n\nHe wrote:\n\n> ${both}`],
	])('%s', (_name, text) => {
		expect(admits(text)).toBeUndefined();
		expect(asks(text)).toBe(false);
	});
});

describe('the agent’s own words count', () => {
	test.each([
		['as an alert', `> [!WARNING]\n> ${ADMISSION} ${QUESTION}`],
		['as a note', `> **Note:** ${ADMISSION}\n> ${QUESTION}`],
		['as a note, colon outside', `- > **Open question**: ${ADMISSION} ${QUESTION}`],
		['after a quotation', `The "Save" button: ${ADMISSION} ${QUESTION}`],
		['before a quotation', `${ADMISSION} ${QUESTION} See "Save".`],
		['between two quotations', `On "Home" ${ADMISSION} ${QUESTION} See “Save”.`],
		['between two code spans', `In \`a.ts\` ${ADMISSION} ${QUESTION} See \`b.ts\`.`],
		['beside apostrophes', `The agent's app didn't start. ${ADMISSION} ${QUESTION} It's off.`],
		['between plural possessives', `The runs' app. ${ADMISSION} ${QUESTION} The agents' port.`],
		['after a leading apostrophe', `Stop 'em. ${ADMISSION} ${QUESTION} The agents' port.`],
		['beside typographic apostrophes', `The agents’ app. ${ADMISSION} ${QUESTION} It’s off.`],
		['after a name in code', `\`x\`'s app. ${ADMISSION} ${QUESTION} The agents' port.`],
		['after a name in bold', `**aidd**'s app. ${ADMISSION} ${QUESTION} The agents' port.`],
		['beside inch signs', `The 27" screen. ${ADMISSION} ${QUESTION} The 24" one.`],
		['after a mark never closed', `The "Save button. ${ADMISSION} ${QUESTION}`],
		['between a stray mark and a quotation', `A "stray. ${ADMISSION} ${QUESTION} See "Save".`],
		['after a curly mark never closed', `The “Save button. ${ADMISSION} ${QUESTION}`],
		['after a backtick never closed', `The \`Save button. ${ADMISSION} ${QUESTION}`],
		['after a fence never closed', `\`\`\`text\n${ADMISSION} ${QUESTION}`],
		['between stray marks of two items', `- A "stray.\n- ${ADMISSION} ${QUESTION}\n- Stray".`],
		['between stray marks of two paragraphs', `A "b\n\n${ADMISSION} ${QUESTION}\n\nc" d`],
		['right after a block quote', `> The user wrote this.\n${ADMISSION} ${QUESTION}`],
	])('%s', (_name, text) => {
		expect(admits(text)).toBeDefined();
		expect(asks(text)).toBe(true);
	});

	test('a contraction is matched as before', () => {
		expect(admits("The agent's browser is gone, so I couldn't verify it.")?.phrase).toBe(
			"couldn't verify",
		);
	});

	test('a question that names its answer in code is still a question', () => {
		expect(asks('Nothing is written yet. Reply `apply everything` to approve.')).toBe(true);
		expect(asks('Nothing is written yet. Reply "go" to continue.')).toBe(true);
	});

	// Two sessions ended before their last steps over sentences like the first two, on 2026-12-29 and 30.
	test.each([
		'Changing only the count would leave the reply impossible to approve, because one is missing.',
		'The log still lists the record as waiting for your decision, although it is completed.',
		'A held reply needs two votes to approve.',
		'Every reply requires approval before it is sent.',
		'The page shows the reply and asks a director to confirm.',
		'- Reply drafts go back to the writer to continue editing.',
		'Reply 102 still needs two votes to approve.',
		'The draft is locked. Reply versions need a second vote to proceed.',
		'It checks the office, and reply votes are counted again to confirm the release.',
		'Every policy change requires approval before the change takes effect.',
		'A release requires approval before the files are sent.',
	])('a sentence about replies and approvals is no question: %s', (text) => {
		expect(asks(`# Review\n\n- ${text}\n\nNothing was changed.`)).toBe(false);
	});

	test.each([
		'Reply yes to approve.',
		'Nothing is written yet. Please reply with a number to continue.',
		'- Reply `go` to proceed',
		'**Reply `go` to confirm.**',
		'The plan is ready: reply APPROVE to continue.',
		'Check the list, then reply "go" to continue.',
		'**Nothing has been written yet.** Reply `apply everything` to approve.',
		'**Next step:** reply `apply` to proceed.',
		'## Reply `apply everything` to approve',
		'1) Reply 1 to approve the plan',
		'→ Reply `yes` to approve',
		'Nothing is written yet — reply `apply` to approve.',
		'(Reply `yes` to approve.)',
		'You can reply `apply everything` to approve.',
		'Just reply yes to proceed.',
		'When you are ready reply `go` to continue.',
		'I am still waiting for your decision.',
		'I have marked the record as waiting for your decision.',
		'Phase 5 requires approval before writing.',
		'This step requires approval before I change anything.',
		'The plan requires approval before the files are changed.',
		'This plan requires approval before implementation.',
		'Phase 3 requires approval before any writes.',
		'This requires approval before we continue.',
	])('a request to the person stays one: %s', (text) => {
		expect(asks(`The report is above.\n\n${text}`)).toBe(true);
	});

	test('the excerpt shows the line as written, quotations included', () => {
		const line = '- **Page:** the "Save" button is `disabled`; I could not verify the rest.';
		expect(admits(`Done.\n\n> I could not verify it.\n\n${line}\nBye.`)).toEqual({
			excerpt: line,
			phrase: 'could not verify',
		});
	});
});

describe('words in the AIDD_RESULT payload', () => {
	const result = (reportMarkdown: string) =>
		`Report below.\n\nAIDD_RESULT: ${JSON.stringify({ directiveCompleted: true, reportMarkdown })}`;

	test('count when they are the agent’s own, with their own line as the excerpt', () => {
		const line = `The "Save" button works. ${ADMISSION}`;
		const text = result(`# Report\n\n${line}\n\n${QUESTION}`);
		expect(admits(text)?.excerpt).toBe(line);
		expect(asks(text)).toBe(true);
	});

	test('do not count when the report quotes them', () => {
		const text = result(
			`# Report\n\n- "${ADMISSION} ${QUESTION}"\n\n\`\`\`\n${QUESTION}\n\`\`\``,
		);
		expect(admits(text)).toBeUndefined();
		expect(asks(text)).toBe(false);
	});

	test('are read out of a fence around the marker', () => {
		expect(asks(`\`\`\`\n${result(QUESTION)}\n\`\`\``)).toBe(true);
	});

	test('a placeholder body stays part of the prose', () => {
		expect(asks(`AIDD_RESULT: { … }\n\n${QUESTION}`)).toBe(true);
	});

	test.each([
		[
			'a path whose backslashes are not escaped',
			String.raw`See C:\users\new. ${ADMISSION} ${QUESTION}`,
		],
		['a path that escapes the closing mark', `${ADMISSION} ${QUESTION} See C:\\temp\\`],
		['a line break', `${ADMISSION}\n${QUESTION}`],
		['a marker on a line of its own', `${ADMISSION} ${QUESTION}\nAIDD_RESULT: {"a":1}\nEnd`],
	])('count in a payload that is no valid JSON: %s', (_name, reason) => {
		const text = `Done.\n\nAIDD_RESULT: {"directiveCompleted":false,"reason":"${reason}"}`;
		expect(admits(text)).toBeDefined();
		expect(asks(text)).toBe(true);
	});

	test('a broken payload leaves the text around it as it was', () => {
		const quoted = `It read "${ADMISSION} ${QUESTION}" before.`;
		const broken = String.raw`AIDD_RESULT: {"reason":"C:\users"}`;
		const unclosed = 'AIDD_RESULT: {"reason":"cut';
		const text = `${quoted}\n${broken}\n${quoted}\n${unclosed}\n${result(quoted)}`;
		expect(admits(text)).toBeUndefined();
		expect(asks(text)).toBe(false);
	});
});

test('hidden words keep the length and the lines of the text', () => {
	const written = 'A “quoted” word\n> a block\r\n\n```\ncode\n```\nand `more`.';
	const [text] = agentTexts(written);
	expect(text?.written).toBe(written);
	expect(text?.own.split('\n').map((line) => line.length)).toEqual(
		written.split('\n').map((line) => line.length),
	);
	expect(text?.own).toBe('A ######## word\n##########\n\n###\n####\n###\nand ######.');
});
