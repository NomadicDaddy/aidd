// Which commits credit an AI as a co-author. GitHub shows such a line, and some projects refuse it.
// For Claude the rule is that of smokestack's commit-msg hook, which stops a line as it is written; a
// project without that hook still learns of it before the work lands. The others are known only by
// the names and addresses their tools write, so that a person called Devin stays a person.

import { gitOutput } from '../lib/gitOutput.ts';

/** A commit that credits an AI, with the line that does. */
export interface AiCoAuthor {
	ai: string;
	commit: string;
	line: string;
	subject: string;
}

const CO_AUTHOR = /^[ \t]*co-authored-by[ \t]*:[ \t"']*(.*)$/iu;

// Tested against the whole credit, name and address.
const ADDRESSES: readonly [ai: string, address: RegExp][] = [
	['Claude', /@(?:[a-z0-9-]+\.)*anthropic\.com(?:[^a-z0-9.-]|$)/iu],
	['Codex', /<(?:codex|noreply)@openai\.com>/iu],
	['Copilot', /[<+]copilot@users\.noreply\.github\.com>/iu],
	['Cursor', /<cursoragent@cursor\.com>/iu],
	['Devin', /[<+]devin-ai-integration\[bot\]@users\.noreply\.github\.com>/iu],
	['Gemini', /[<+]gemini-code-assist\[bot\]@users\.noreply\.github\.com>/iu],
];

// Tested against the name alone. Claude counts alone or before a product or model name: "Claude
// Monet" is a person.
const NAMES: readonly [ai: string, name: RegExp][] = [
	[
		'Claude',
		/^claude(?:$|[ \t_.,/([-]*(?:v?\d|bot\]|(?:agent|ai|anthropic|assistant|cli|code|cowork|desktop|fable|haiku|instant|mythos|opus|sonnet)(?!\p{L})))/iu,
	],
	['Codex', /^(?:openai )?codex(?: cli| agent)?$/iu],
	['Copilot', /^(?:github )?copilot(?: agent)?$/iu],
	['Cursor', /^cursor ?agent$/iu],
	['Devin', /^devin(?: ai|-ai-integration\[bot\])$/iu],
	['Gemini', /^(?:google )?gemini(?: cli| code assist|-cli|-code-assist\[bot\])?$/iu],
];

/**
 * The AI that a line of a commit message credits as a co-author.
 * @param line The line.
 * @returns Its name, or undefined for any other line.
 */
export function creditedAi(line: string): string | undefined {
	const credited = CO_AUTHOR.exec(line)?.[1];
	if (credited === undefined) return undefined;
	const name = credited.replace(/[ \t"'\r]*(?:<.*)?$/u, '');
	const found =
		ADDRESSES.find(([, address]) => address.test(credited)) ??
		NAMES.find(([, pattern]) => pattern.test(name));
	return found?.[0];
}

/**
 * The commits of `base..head` that credit an AI as a co-author, newest first.
 * @param dir A checkout of the repository.
 * @param base The commit the work started from.
 * @param head The work's last commit.
 * @returns One entry for each such line, or undefined when git could not read the commits.
 */
export async function aiCoAuthors(
	dir: string,
	base: string,
	head: string,
): Promise<AiCoAuthor[] | undefined> {
	const log = await gitOutput(dir, ['log', '-z', '--format=%H%n%B', `${base}..${head}`, '--']);
	if (log === undefined) return undefined;
	return log.split('\0').flatMap((entry) => {
		const [commit = '', ...message] = entry.split('\n');
		const [subject = ''] = message;
		return message.flatMap((line) => {
			const ai = creditedAi(line);
			return ai === undefined ? [] : [{ ai, commit, line: line.trim(), subject }];
		});
	});
}
