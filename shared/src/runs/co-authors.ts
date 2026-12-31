// Which commits credit Claude as a co-author. GitHub shows such a line, and some projects refuse it.
// The rule for a line is that of smokestack's commit-msg hook, which stops one as it is written; a
// project without that hook still learns of it before the work lands.

import { gitOutput } from '../lib/gitOutput.ts';

/** A commit that credits Claude, with the line that does. */
export interface ClaudeCoAuthor {
	commit: string;
	line: string;
	subject: string;
}

const CO_AUTHOR = /^[ \t]*co-authored-by[ \t]*:[ \t"']*(.*)$/iu;
const ANTHROPIC_ADDRESS = /@(?:[a-z0-9-]+\.)*anthropic\.com(?:[^a-z0-9.-]|$)/iu;
// Claude alone, or Claude and a product or model name. "Claude Monet" is a person.
const CLAUDE_NAME =
	/^claude(?:$|[ \t_.,/([-]*(?:v?\d|bot\]|(?:agent|ai|anthropic|assistant|cli|code|cowork|desktop|fable|haiku|instant|mythos|opus|sonnet)(?!\p{L})))/iu;

/**
 * Whether a line of a commit message credits Claude as a co-author.
 * @param line The line.
 */
export function creditsClaude(line: string): boolean {
	const credited = CO_AUTHOR.exec(line)?.[1];
	if (credited === undefined) return false;
	const name = credited.replace(/[ \t"'\r]*(?:<.*)?$/u, '');
	return ANTHROPIC_ADDRESS.test(credited) || CLAUDE_NAME.test(name);
}

/**
 * The commits of `base..head` that credit Claude as a co-author, newest first.
 * @param dir A checkout of the repository.
 * @param base The commit the work started from.
 * @param head The work's last commit.
 * @returns The commits, or undefined when git could not read them.
 */
export async function claudeCoAuthors(
	dir: string,
	base: string,
	head: string,
): Promise<ClaudeCoAuthor[] | undefined> {
	const log = await gitOutput(dir, ['log', '-z', '--format=%H%n%B', `${base}..${head}`, '--']);
	if (log === undefined) return undefined;
	return log.split('\0').flatMap((entry) => {
		const [commit = '', subject = '', ...body] = entry.split('\n');
		const line = [subject, ...body].find(creditsClaude);
		return line === undefined ? [] : [{ commit, line: line.trim(), subject }];
	});
}
