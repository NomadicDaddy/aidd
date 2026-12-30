// One quoted word, also of several quoted pieces ('it'\''s'), or a comment.
const quotedPattern = /(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\['"])+|(?<=^|\s)#[^\n]*/gm;
const quotedPiecePattern = /'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\(['"])/g;
// A quoted word while the line is split: its number between two characters no command holds.
const markPattern = /\uE000(\d+)\uE001/g;
// A shell that is handed a line to run, as Codex does with every command.
const shellPattern =
	/^(?:\S*[/\\])?(?:bash|cmd|powershell|pwsh|sh|zsh)(?:\.exe)?\s(?:[^\uE000]*\s)?(?:-(?:Command|l?c)|\/c)\s+\uE000(\d+)\uE001/i;
const heredocPattern = /<<-?\s*(['"]?)(\w+)\1/;
// What may stand before the program: `(`, `!`, `if`, `CI=1`, `out=$(`, `$out =`, `time`, `timeout 300`,
// `xargs`.
const leadPattern =
	/^\s*(?:[({!]\s*|(?:command|do|else|env|exec|if|nohup|then|time|until|while)\s+|\w+=\$\(\s*|\w+=\S*\s+|\$\w+\s*=\s*|(?:timeout|xargs)\s+(?:(?:-\S+|[\d.]+[smhd]?)\s+)*)*/;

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

function unquoted(word: string): string {
	return word.replace(
		quotedPiecePattern,
		(_piece, single?: string, double?: string, escaped?: string) =>
			single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped ?? '',
	);
}

// A quoted plain word, such as "build", counts as if it had no quotes. Any other is only text.
function plainWord(text: string): string {
	return /^[\w:.@/\\-]+$/.test(text) ? text : ' ';
}

/**
 * The commands a shell line runs, each from its program on, without what only looks like one:
 * quoted text, a comment, the text of a heredoc, a redirect (`2>&1`, `&> log`) and a continued
 * line. A line handed over to a shell, as in `bash -c "…"`, is read the same way.
 */
export function shellCommands(command: string): string[] {
	const quoted: string[] = [];
	const marked = withoutHeredocBodies(command).replace(quotedPattern, (word) => {
		if (word.startsWith('#')) return ' ';
		quoted.push(unquoted(word));
		return `\uE000${quoted.length - 1}\uE001`;
	});
	const textOf = (index: string): string => quoted[Number(index)] ?? '';
	return marked
		.replace(/\d?>&\d|&>|\\\n/g, ' ')
		.split(/[;&|\n]+/)
		.flatMap((part) => {
			// The program may be a quoted path with spaces, so only its file name is kept.
			const run = part
				.replace(leadPattern, '')
				.replace(/^\uE000(\d+)\uE001/, (_mark, index: string) =>
					plainWord(textOf(index).replace(/^.*[/\\]/, '')),
				);
			const handedOver = shellPattern.exec(run)?.[1];
			if (handedOver !== undefined) return shellCommands(textOf(handedOver));
			return [run.replace(markPattern, (_mark, index: string) => plainWord(textOf(index)))];
		})
		.filter((part) => part.trim() !== '');
}

/** Whether a shell line runs more than one step. A step into a folder before it and a pipe that
 * only shortens its output belong to the same step. */
export function runsSeveralCommands(command: string): boolean {
	const [first = '', ...rest] = shellCommands(command);
	const steps = /^(?:cd|Set-Location)\s/i.test(first) ? rest : [first, ...rest];
	return steps.filter((part) => !/^(?:tail|head|Select-Object)\b/i.test(part)).length > 1;
}
