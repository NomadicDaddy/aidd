// Codex hands over the whole line as one quoted argument of its shell.
const shellWrapperPattern = /^[^'\n]{0,200}?\s(?:-(?:Command|l?c)|\/c)\s+(['"])([\s\S]*)\1\s*$/i;
const heredocPattern = /<<-?\s*(['"]?)(\w+)\1/;
// Commands that read or print. What they name isn't run.
const readerPattern =
	/^\s*(?:awk|cat|echo|find|git|grep|head|less|ls|printf|rg|sed|tail|wc|Get-Content|Select-String|Write-Output)\b/i;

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
 * The commands a shell line runs, one per entry, without what only looks like one: the text of a
 * heredoc, quoted text, a redirect (`2>&1`, `&> log`) and a continued line.
 */
function shellCommands(command: string): string[] {
	const line = shellWrapperPattern.exec(command)?.[2] ?? command;
	return withoutHeredocBodies(line)
		.replace(/'[^'\n]*'|"[^"\n]*"|\d?>&\d|&>|\\\n/g, ' ')
		.split(/[;&|\n]+/)
		.filter((part) => part.trim() !== '');
}

/** The shell line without the commands that only read or print, one command per row. */
export function commandsThatRun(command: string): string {
	return shellCommands(command)
		.filter((part) => !readerPattern.test(part))
		.join('\n');
}

/** Whether a shell line runs more than one step. A step into a folder before it and a pipe that
 * only shortens its output belong to the same step. */
export function runsSeveralCommands(command: string): boolean {
	const [first = '', ...rest] = shellCommands(command);
	const steps = /^\s*(?:cd|Set-Location)\s/i.test(first) ? rest : [first, ...rest];
	return steps.filter((part) => !/^\s*(?:tail|head|Select-Object)\b/i.test(part)).length > 1;
}
