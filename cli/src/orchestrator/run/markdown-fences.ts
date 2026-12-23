// A fence opens on three or more backticks or tildes. It closes, as in CommonMark, only on a line of
// the same character at least as long as the opener with nothing but whitespace after it, so a
// ```sh example inside a ````md fence does not close the outer one. Leading indentation is allowed
// on both, since catalogue fences often sit under a numbered step.
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;

function closesFence(line: string, opener: string): boolean {
	const char = opener.startsWith('`') ? '`' : '~';
	return new RegExp(`^\\s*${char}{${opener.length},}\\s*$`).test(line);
}

/**
 * Each line with whether it sits in a fenced code block (the fence lines included), so a shell
 * comment such as `# start the server` inside a fence is never read as a heading or a rule.
 */
export function markFences(lines: readonly string[]): [string, boolean][] {
	let opener: string | undefined;
	return lines.map((line): [string, boolean] => {
		if (opener !== undefined) {
			if (closesFence(line, opener)) opener = undefined;
			return [line, true];
		}
		opener = FENCE_OPEN.exec(line)?.[1];
		return [line, opener !== undefined];
	});
}
