// Codex hands over the whole line as one quoted argument of its shell.
const shellWrapperPattern = /^[^'\n]{0,200}?\s(?:-(?:Command|l?c)|\/c)\s+(['"])([\s\S]*)\1\s*$/i;
const heredocPattern = /<<-?\s*(['"]?)(\w+)\1/;
// What may stand before the program: `(`, `!`, `if`, `CI=1`, `out=$(`, `time`, `timeout 300`.
const leadPattern =
	/^\s*(?:[({!]\s*|(?:command|do|else|env|exec|if|nohup|then|time|until|while)\s+|\w+=\$\(\s*|\w+=\S*\s+|timeout\s+(?:(?:-\S+|[\d.]+[smhd]?)\s+)*)*/;

function withoutHeredocBodies(line: string): string {
	const kept: string[] = [];
	let delimiter: string | undefined;
	for (const row of line.split('\n')) {
		if (delimiter === undefined) {
			kept.push(row);
			delimiter = heredocPattern.exec(row)?.[2];
		} else if (row.trim() === delimiter) {
			delimiter = undefined;
		}
	}
	return kept.join('\n');
}

/**
 * The commands a shell line runs, each from its program on, without what only looks like one: the
 * text of a heredoc, a redirect (`2>&1`, `&> log`), a continued line and quoted text. A quoted
 * plain word, such as `"build"` or a path, keeps its place without the quotes.
 */
export function shellCommands(command: string): string[] {
	const line = shellWrapperPattern.exec(command)?.[2] ?? command;
	return withoutHeredocBodies(line)
		.replace(/(['"])([\w:.@/\\-]+)\1/g, '$2')
		.replace(/'[^'\n]*'|"[^"\n]*"|\d?>&\d|&>|\\\n/g, ' ')
		.split(/[;&|\n]+/)
		.map((part) => part.replace(leadPattern, ''))
		.filter((part) => part.trim() !== '');
}

/** Whether a shell line runs more than one step. A step into a folder before it and a pipe that
 * only shortens its output belong to the same step. */
export function runsSeveralCommands(command: string): boolean {
	const [first = '', ...rest] = shellCommands(command);
	const steps = /^(?:cd|Set-Location)\s/i.test(first) ? rest : [first, ...rest];
	return steps.filter((part) => !/^(?:tail|head|Select-Object)\b/i.test(part)).length > 1;
}
