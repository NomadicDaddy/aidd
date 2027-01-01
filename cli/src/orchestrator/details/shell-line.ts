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
	/** Whether the step right after this one reads its exit code, as `echo "exit: $?"` does. */
	isExitRead: boolean;
	/** What is left to read of the step's output. */
	output: 'hidden' | 'shortened' | 'whole';
	/** What shows that the line got to this step. A skipped one leaves no word, no matter why.
	 * - `always`: it can't be skipped.
	 * - `inFolder`: only a step into its folder stands before it, which prints a word if it fails.
	 * - `afterPass`: behind `&&`, where only an exit code of zero shows it.
	 * - `unsure`: behind `||` or `!`, or in a condition or a loop, where nothing does. */
	runs: 'afterPass' | 'always' | 'inFolder' | 'unsure';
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
	/** The step with what stands before its program. */
	program: string;
	text: string;
}

/** Steps in brackets, or in a loop or a condition, and what stands behind the end of it. */
interface Group {
	behind: string;
	from: number;
	isConditional: boolean;
	to: number;
}

type OpenGroup = Omit<Group, 'behind' | 'to'>;

interface RawLine {
	groups: Group[];
	steps: RawStep[];
}

const groupMarkPattern =
	/(?<opens>\(|(?<!\S)\{(?=\s|$)|(?<word>(?<=^(?:[\s({!]|do|else|then)*)(?:do|if)(?=\s|$)))|\)|(?<!\S)\}(?!\S)|^\s*(?:done|fi)(?![\w-])/g;

/** The groups that end in this step. `open` holds those that haven't ended. */
function endGroups(program: string, index: number, open: OpenGroup[]): Group[] {
	const groups: Group[] = [];
	for (const mark of program.matchAll(groupMarkPattern)) {
		if (mark.groups?.opens) {
			open.push({ from: index, isConditional: mark.groups.word !== undefined });
			continue;
		}
		const start = open.pop();
		if (start === undefined) continue;
		groups.push({ ...start, behind: program.slice(mark.index + mark[0].length), to: index });
	}
	return groups;
}

function rawSteps(marked: string): RawLine {
	const line = marked.replace(/\d?>&\d|\\\n/g, ' ').replace(/&>/g, ' > ');
	const groups: Group[] = [];
	const open: OpenGroup[] = [];
	const steps: RawStep[] = [];
	for (const [, program = '', separator = ''] of line.matchAll(/([^;&|\n]*)([;&|\n]*)/g)) {
		groups.push(...endGroups(program, steps.length, open));
		const text = program.replace(leadPattern, '');
		if (text.trim() === '') continue;
		const before = steps.at(-1)?.after ?? '';
		steps.push({ after: separator.replace(/\n/g, ''), before, program, text });
	}
	return { groups, steps };
}

const isPipe = (separator: string): boolean => separator === '|' || separator === '|&';

/** What is left of an output that ends at this step, by the redirect and the pipe behind it. */
function outputBehind(
	steps: readonly RawStep[],
	index: number,
	behind: string,
): ShellStep['output'] {
	if (steps[index]?.after === '&' || redirectPattern.test(behind)) return 'hidden';
	const later = steps.slice(index);
	const pipeEnd = later.findIndex(({ after }) => !isPipe(after));
	const readers = later.slice(1, pipeEnd === -1 ? undefined : pipeEnd + 1);
	return outputAfter(readers.map((step) => step.text.trim()));
}

const runsAfter: Record<string, ShellStep['runs']> = { '&&': 'afterPass', '||': 'unsure' };
const conditionPattern = /^[\s({]*(?:!|(?:if|until|while)\s)/;
// One with a redirect may fail without a word, so it is a step like any other.
const folderPattern = /^(?:cd|Set-Location)\s[^>]*$/i;

function isFolderStep(step: Pick<RawStep, 'text'> | undefined): boolean {
	return step !== undefined && folderPattern.test(step.text);
}

/** When a step runs, by what stands before it. */
function reachedWhen(steps: readonly RawStep[], index: number): ShellStep['runs'] {
	const { before, program } = steps[index] as RawStep;
	if (conditionPattern.test(program)) return 'unsure';
	if (isPipe(before)) return reachedWhen(steps, index - 1);
	if (before === '&&' && isFolderStep(steps[index - 1])) {
		return rarest([reachedWhen(steps, index - 1), 'inFolder']);
	}
	return runsAfter[before] ?? 'always';
}

function rarest(all: readonly ShellStep['runs'][]): ShellStep['runs'] {
	const byRarity = ['unsure', 'afterPass', 'inFolder'] as const;
	return byRarity.find((runs) => all.includes(runs)) ?? 'always';
}

/** What each step of a group shares of the group's output: an empty rest shows nothing of several. */
function sharedOutput(
	output: ShellStep['output'],
	steps: readonly Pick<RawStep, 'text'>[],
): ShellStep['output'] {
	const isAlone = steps.filter((step) => !isFolderStep(step)).length < 2;
	return output === 'shortened' && !isAlone ? 'hidden' : output;
}

function groupsAround({ groups }: RawLine, index: number): Group[] {
	return groups.filter(({ from, to }) => from <= index && index <= to);
}

/** What a step's own redirect and pipe and those of the groups around it leave of its output. */
function outputOf(line: RawLine, index: number): ShellStep['output'] {
	const { steps } = line;
	const left = [
		outputBehind(steps, index, steps[index]?.text ?? ''),
		...groupsAround(line, index).map(({ behind, from, to }) =>
			sharedOutput(outputBehind(steps, to, behind), steps.slice(from, to + 1)),
		),
	];
	return (['hidden', 'shortened'] as const).find((output) => left.includes(output)) ?? 'whole';
}

/** When a step runs if a redirect behind it could hide that the step into its folder failed. */
function whenMuted(runs: ShellStep['runs']): ShellStep['runs'] {
	return runs === 'inFolder' ? 'afterPass' : runs;
}

/** When a step runs, by what stands before it and around it. */
function reachedInGroups(line: RawLine, index: number): ShellStep['runs'] {
	const around = groupsAround(line, index);
	const runs = rarest([
		reachedWhen(line.steps, index),
		...around.map(({ from, isConditional }) =>
			isConditional ? 'unsure' : reachedWhen(line.steps, from),
		),
	]);
	return around.some(({ behind }) => behind.includes('>')) ? whenMuted(runs) : runs;
}

/** What becomes of a step's output and exit code, by what stands after it. */
function readSurroundings(line: RawLine, index: number): Omit<ShellStep, 'isExitRead' | 'text'> {
	const later = line.steps.slice(index);
	const runs = reachedInGroups(line, index);
	const endsOnlyIfPassed = later.slice(0, -1).every((step) => step.after === '&&');
	return {
		decidesExit: endsOnlyIfPassed && later[0]?.after !== '&' && runs !== 'unsure',
		output: outputOf(line, index),
		runs,
	};
}

/** A step of a line that was handed to a shell. What becomes of that shell's output counts, too. */
function within(shell: ShellStep, step: ShellStep, steps: readonly ShellStep[]): ShellStep {
	const runs = rarest([shell.runs, step.runs]);
	return {
		decidesExit: shell.decidesExit && step.decidesExit,
		isExitRead: step.isExitRead || (step === steps.at(-1) && shell.isExitRead),
		output: shell.output === 'whole' ? step.output : sharedOutput(shell.output, steps),
		runs: shell.text.includes('>') ? whenMuted(runs) : runs,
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
	const textWithin = (program: string): string =>
		program.replace(markPattern, (_mark, mark: string) => textOf(mark));
	const line = rawSteps(marked);
	return line.steps
		.flatMap((raw, index, steps) => {
			const next = raw.after === '&' ? '' : textWithin(steps[index + 1]?.program ?? '');
			const surroundings = {
				...readSurroundings(line, index),
				isExitRead: next.includes('$?'),
			};
			// The program may be a quoted path with spaces, so only its file name is kept.
			const run = raw.text.replace(/^\uE000(\d+)\uE001/, (_mark, mark: string) =>
				plainWord(textOf(mark).replace(/^.*[/\\]/, '')),
			);
			const handedOver = shellPattern.exec(run)?.[1];
			if (handedOver !== undefined) {
				return shellSteps(textOf(handedOver)).map((step, _at, inner) =>
					within({ ...surroundings, text: raw.text }, step, inner),
				);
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
	const steps = folderPattern.test(first) ? rest : [first, ...rest];
	return steps.filter((part) => !shortenerPattern.test(part)).length > 1;
}
