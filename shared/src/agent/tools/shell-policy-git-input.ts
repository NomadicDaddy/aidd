/**
 * The texts bash could turn one command string into before it reads words.
 *
 * Bash deletes a backslash-newline pair and lifts every redirection out of a simple command before
 * it looks at the words. The destructive-git check splits on newlines and on `&` and `|`, so a
 * line continuation cut a command in two and `2>&1` between a subcommand and its flag put them in
 * different segments, while a redirect target after `git` was read as the subcommand.
 *
 * Bash also expands a variable the command bound itself before it runs anything, and splits an
 * unquoted value into words. `x='git reset --hard'; $x` ran a reset that no word of the text
 * spelled, `git -C $d` with `d='. reset --hard'` handed git a subcommand, and
 * `x=reForce; git -c clean.requi$x=false` spelled the setting that makes `git clean` delete. So
 * each command is also read with every bound reference replaced by its value. A variable the
 * command doesn't bind is already refused by the containment sweep, which can't bound it.
 *
 * None of these rewrites is applied in place. A backslash before `>` makes it an ordinary argument,
 * and removing that "redirection" would remove the flag after it, so the original text is judged as
 * well and any reading can deny.
 */

/** An optional descriptor, a redirection operator, and its target word. `<<` is a heredoc. */
const REDIRECTION =
	/\d*(?:&>>?|>>|>&|>\||>|<<<|<&|(?<!<)<(?![<(]))[ \t]*(?:"[^"]*"|'[^']*'|[^\s;|&()<>]+)/g;

const NAME = '[A-Za-z_][A-Za-z0-9_]*';
/** `NAME=value` where a word starts, with a whole-quoted, single-word or empty value. */
const ASSIGNMENT = new RegExp(`(?:^|[\\s;&|(])(${NAME})=('[^']*'|"[^"]*"|[^\\s;&|()<>]*)`, 'g');
const REFERENCE = new RegExp(`\\$(?:\\{(${NAME})\\}|(${NAME}))`, 'g');

/** More readings than this and the command is not judged but refused. */
const MAX_READINGS = 64;

export function liftRedirections(command: string): string {
	return command.replace(REDIRECTION, ' ');
}

function unquotedValue(value: string): string {
	const quoted = /^(['"])([\s\S]*)\1$/.exec(value);
	return quoted === null ? value : (quoted[2] ?? '');
}

/** Every value the command assigns to each name, in any branch: any of them can be the one used. */
function bindings(command: string): Map<string, string[]> {
	const found = new Map<string, string[]>();
	for (const match of command.matchAll(ASSIGNMENT)) {
		const name = match[1] ?? '';
		const values = found.get(name) ?? [];
		values.push(unquotedValue(match[2] ?? ''));
		found.set(name, values);
	}
	return found;
}

/** The text with each reference replaced, once, by each combination of its name's values. */
function substituteOnce(text: string, bound: Map<string, string[]>): null | string[] {
	let readings = [''];
	let cursor = 0;
	for (const match of text.matchAll(REFERENCE)) {
		const values = bound.get(match[1] ?? match[2] ?? '');
		if (values === undefined) continue;
		const start = match.index ?? 0;
		const literal = text.slice(cursor, start);
		readings = readings.flatMap((reading) => values.map((value) => reading + literal + value));
		if (readings.length > MAX_READINGS) return null;
		cursor = start + match[0].length;
	}
	return readings.map((reading) => reading + text.slice(cursor));
}

function refersToBound(text: string, bound: Map<string, string[]>): boolean {
	return [...text.matchAll(REFERENCE)].some((match) => bound.has(match[1] ?? match[2] ?? ''));
}

/**
 * The command with every reference to a name it binds replaced by that name's value, unquoted
 * where the reference was, so the words split as bash splits them.
 *
 * Each round resolves one more link of a chain like `b=$a`, and a chain with no cycle has at most
 * one link per bound name. A reading that still refers to a bound name after that many rounds
 * (a cycle such as `a=$a`), or more readings than {@link MAX_READINGS}, can't be judged: the
 * result is null and the command is refused. A fixed round limit used to stop short, so a
 * five-link chain left `git -C $e` for the `-C` exemption to pass.
 * @param command One reading of the command.
 * @returns The substituted readings, or null when they can't all be resolved.
 */
export function boundReadings(command: string): null | string[] {
	const bound = bindings(command);
	if (bound.size === 0) return [];
	let readings = [command];
	for (let round = 0; round <= bound.size; round += 1) {
		const next: string[] = [];
		for (const text of readings) {
			const substituted = substituteOnce(text, bound);
			if (substituted === null) return null;
			next.push(...substituted);
		}
		readings = [...new Set(next)];
		if (readings.length > MAX_READINGS) return null;
		if (!readings.some((text) => refersToBound(text, bound))) {
			return readings.filter((text) => text !== command);
		}
	}
	return null;
}

/**
 * @param command The command as the agent sent it.
 * @returns Every text bash could turn it into, or null when its bound variables can't be resolved.
 */
export function gitReadings(command: string): null | string[] {
	const joined = command.replace(/\\\r?\n/g, '');
	const base = [command, joined, liftRedirections(joined)];
	const expanded: string[] = [];
	for (const reading of base) {
		const readings = boundReadings(reading);
		if (readings === null) return null;
		expanded.push(...readings);
	}
	return [...new Set([...base, ...expanded, ...expanded.map(liftRedirections)])];
}
