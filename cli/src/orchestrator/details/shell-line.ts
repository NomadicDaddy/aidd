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

/** One program of a shell line, and what becomes of its output and its exit code. */
export interface ShellStep {
	/** Whether the line can only end without an error if this step did. */
	decidesExit: boolean;
	/** What is left to read of the step's output. */
	output: 'hidden' | 'shortened' | 'whole';
	/** The step from its program on. */
	text: string;
}

// To a file, or to /dev/null. `2>` sends only the messages on the error stream there.
const redirectPattern = /(?:^|[^\d>=-])1?>/;
const shortenerPattern = /^(?:tail|head|Select-Object)\b/i;

/** What a pipe leaves of a step's output, by the programs it goes through. */
function outputAfter(readers: readonly string[]): ShellStep['output'] {
	const shown = readers.filter((reader) => !/^tee\b/i.test(reader));
	if (shown.length === 0) return 'whole';
	return shown.every((reader) => shortenerPattern.test(reader)) ? 'shortened' : 'hidden';
}

interface RawStep {
	after: string;
	before: string;
	text: string;
}

function rawSteps(marked: string): RawStep[] {
	const line = marked.replace(/\d?>&\d|\\\n/g, ' ').replace(/&>/g, ' > ');
	const steps: RawStep[] = [];
	for (const [, program = '', separator = ''] of line.matchAll(/([^;&|\n]*)([;&|\n]*)/g)) {
		const text = program.replace(leadPattern, '');
		if (text.trim() === '') continue;
		const before = steps.at(-1)?.after ?? '';
		steps.push({ after: separator.replace(/\n/g, ''), before, text });
	}
	return steps;
}

const isPipe = (separator: string): boolean => separator === '|' || separator === '|&';

/** What becomes of a step's output and exit code, by what stands after it. */
function readSurroundings(steps: readonly RawStep[], index: number): Omit<ShellStep, 'text'> {
	const later = steps.slice(index);
	const pipeEnd = later.findIndex(({ after }) => !isPipe(after));
	const readers = later.slice(1, pipeEnd === -1 ? undefined : pipeEnd + 1);
	const { after, before, text } = later[0] as RawStep;
	const isInBackground = after === '&';
	const endsOnlyIfPassed = later.slice(0, -1).every((step) => step.after === '&&');
	return {
		decidesExit: endsOnlyIfPassed && !isInBackground && before !== '||',
		output:
			isInBackground || redirectPattern.test(text)
				? 'hidden'
				: outputAfter(readers.map((step) => step.text.trim())),
	};
}

/** A step of a line that was handed to a shell. What becomes of that shell's output counts, too. */
function within(shell: Omit<ShellStep, 'text'>, step: ShellStep): ShellStep {
	return {
		decidesExit: shell.decidesExit && step.decidesExit,
		output: shell.output === 'whole' ? step.output : shell.output,
		text: step.text,
	};
}

/**
 * The commands a shell line runs, each from its program on, without what only looks like one:
 * quoted text, a comment, the text of a heredoc and a continued line. A line handed over to a
 * shell, as in `bash -c "…"`, is read the same way.
 */
export function shellSteps(command: string): ShellStep[] {
	const quoted: string[] = [];
	const marked = withoutHeredocBodies(command).replace(quotedPattern, (word) => {
		if (word.startsWith('#')) return ' ';
		quoted.push(unquoted(word));
		return `\uE000${quoted.length - 1}\uE001`;
	});
	const textOf = (index: string): string => quoted[Number(index)] ?? '';
	return rawSteps(marked)
		.flatMap((raw, index, steps) => {
			const surroundings = readSurroundings(steps, index);
			// The program may be a quoted path with spaces, so only its file name is kept.
			const run = raw.text.replace(/^\uE000(\d+)\uE001/, (_mark, mark: string) =>
				plainWord(textOf(mark).replace(/^.*[/\\]/, '')),
			);
			const handedOver = shellPattern.exec(run)?.[1];
			if (handedOver !== undefined) {
				return shellSteps(textOf(handedOver)).map((step) => within(surroundings, step));
			}
			const text = run.replace(markPattern, (_mark, mark: string) => plainWord(textOf(mark)));
			return [{ ...surroundings, text }];
		})
		.filter(({ text }) => text.trim() !== '');
}

/** Whether a shell line runs more than one step. A step into a folder before it and a pipe that
 * only shortens its output belong to the same step. */
export function runsSeveralCommands(command: string): boolean {
	const [first = '', ...rest] = shellSteps(command).map(({ text }) => text);
	const steps = /^(?:cd|Set-Location)\s/i.test(first) ? rest : [first, ...rest];
	return steps.filter((part) => !shortenerPattern.test(part)).length > 1;
}
