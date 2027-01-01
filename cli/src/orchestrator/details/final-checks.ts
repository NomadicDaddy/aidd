import type { FinalCheckStatus, FinalCheckSummary } from './types.ts';

import { finalCheckStatusFromOutput } from './classification.ts';
import { runsSeveralCommands, type ShellStep, shellSteps } from './shell-line.ts';

type CheckName = keyof FinalCheckSummary;

/** A check that a shell line runs. The full gate has no step: it counts wherever it is named. */
export interface FinalCheckRun {
	check: CheckName;
	step?: ShellStep;
}

/** What a shell line's result says about one check: `clear` means no failure, without proof of a pass. */
type CheckResult = 'clear' | 'unknown' | FinalCheckStatus;

const scriptRunner = String.raw`(?:bun|npm|pnpm|yarn)\s+run\s+`;
// The script itself or a part of it, such as `build:frontend`.
const scriptEnd = String.raw`(?=[\s):]|$)`;
// A tool by its name or path, by itself or through bunx, npx, bun, node or a package manager.
const toolRunner = String.raw`(?:(?:bunx|npx|node|bun(?:\s+(?:x|run))?|(?:npm|pnpm|yarn)(?:\s+(?:exec|run))?)(?:\.(?:cmd|exe))?\s+(?:-\S+\s+)*)?(?:\S*[/\\])?`;
const toolEnd = String.raw`(?:@\S+|\.(?:cmd|exe|js|cjs|mjs))?(?=[\s)]|$)`;
const checkPatterns: readonly [keyof FinalCheckSummary, RegExp][] = [
	[
		'typecheck',
		new RegExp(`^(?:${scriptRunner}typecheck${scriptEnd}|${toolRunner}tsc${toolEnd})`, 'i'),
	],
	[
		'build',
		new RegExp(
			`^(?:${scriptRunner}build${scriptEnd}|${toolRunner}vite${toolEnd}\\s+build\\b)`,
			'i',
		),
	],
	[
		'format',
		new RegExp(`^(?:${scriptRunner}format${scriptEnd}|${toolRunner}prettier${toolEnd})`, 'i'),
	],
];

/** The checks a shell line runs, by the program and the script each of its commands names. A line
 * that only mentions a check runs none. The full gate counts wherever it is named. */
export function classifyFinalChecks(command: string): FinalCheckRun[] {
	const steps = shellSteps(command);
	const runs: FinalCheckRun[] = [];
	if (/\b(?:bun|npm|pnpm|yarn)\s+run\s+smoke:qc\b/i.test(command))
		runs.push({ check: 'smokeQc' });
	for (const [check, pattern] of checkPatterns) {
		const step = steps.filter(({ text }) => pattern.test(text)).at(-1);
		if (step) runs.push({ check, step });
	}
	return runs;
}

const namedFailurePattern = /\bscript "[^"]+" exited with code (?!0\b)\d|\[FAIL\]\s/i;

// How each check names its own failure. The full gate has none: its output names the step that
// failed inside it, and a missed gate failure costs more than a wrong one.
const ownFailurePatterns: Partial<Record<keyof FinalCheckSummary, RegExp>> = {
	build: /(?:\bscript "|\[FAIL\]\s+)build|\bbuild failed\b|\berror during build\b/i,
	format: /(?:\bscript "|\[FAIL\]\s+)format|\bcode style issues\b|^\[error\] /im,
	typecheck: /(?:\bscript "|\[FAIL\]\s+)type-?check|\berror TS\d/i,
};

// How each check says that it passed. The type check says nothing.
const ownPassPatterns: Partial<Record<CheckName, RegExp>> = {
	build: /\[PASS\]\s+build|\bbuilt in [\d.]+/i,
	format: /\[PASS\]\s+format|\bAll matched files use Prettier code style/i,
	typecheck: /\[PASS\]\s+type-?check/i,
};
// `exit: 1`, `TYPES_EXIT=1` or `typecheck exit code: 1`, as printed by `echo "exit: $?"`.
const printedExitPattern = /exit(?:\s+code)?\s*[:=]\s*(\d+)\s*$/gim;
const wrapperZeroPattern = /(?:^|\n)\s*(?:Exit code|\[exit code):?\s*0\]?\s*$/i;
// A script's name as its runner prints it, and what stands for an empty output.
const silentLinePattern =
	/^\s*(?:\$ .*|\(.*\bno output\)|(?:Exit code|\[exit code):?\s*0\]?)?\s*$/i;

function showsOwnFailure(check: CheckName, text: string): boolean {
	return ownFailurePatterns[check]?.test(text) ?? false;
}

interface LineResult {
	command: string;
	exitCode: number | undefined;
	runs: readonly FinalCheckRun[];
	text: string;
}

/** Whether the line got to this step. A step into its folder that fails isn't silent. */
function hasRun({ decidesExit, runs }: ShellStep, isSilent: boolean): boolean {
	return runs === 'always' || decidesExit || (runs === 'inFolder' && isSilent);
}

/** Whether what is left of the output would show that the check failed, and that it ran at all. */
function canTell(check: CheckName, step: ShellStep, { text }: LineResult): boolean {
	if (ownPassPatterns[check]?.test(text)) return true;
	// Nothing was cut from an output that is empty.
	const isSilent = text.split('\n').every((line) => silentLinePattern.test(line));
	const isComplete = step.output === 'whole' || (step.output === 'shortened' && isSilent);
	return isComplete && hasRun(step, isSilent);
}

function onlyPrintedStatus({ command, text }: LineResult): string | undefined {
	const printed = [...text.matchAll(printedExitPattern)];
	const isOnly = printed.length === 1 && command.split('$?').length === 2;
	return isOnly ? printed[0]?.[1] : undefined;
}

/** What `check > log; echo "exit: $?"` prints of a check whose output is gone. `$?` belongs to the
 * step right before it, and where a line reads it twice, one number doesn't show whose it is. Behind
 * `&&` only a zero shows that the check ran. */
function readPrintedExit({ isExitRead, runs }: ShellStep, line: LineResult): CheckResult {
	const status = isExitRead ? onlyPrintedStatus(line) : undefined;
	if (status === undefined) return 'unknown';
	if (runs === 'unsure') return 'unknown';
	if (status === '0') return 'passed';
	return runs === 'always' ? 'failed' : 'unknown';
}

/** Whether a failed shell line blames another step only: `typecheck; test` whose test failed says
 * nothing about the type check. A failure that names no step belongs to every check in the line, and
 * so does every failure of a line that runs nothing else. */
function namesAnotherStep(check: CheckName, { command, runs, text }: LineResult): boolean {
	if (showsOwnFailure(check, text) || !runsSeveralCommands(command)) return false;
	return namedFailurePattern.test(text) || runs.some((run) => showsOwnFailure(run.check, text));
}

/** Whether the line ended without an error and could only do so if this step did. */
function provesPass({ decidesExit }: ShellStep, { exitCode, text }: LineResult): boolean {
	return decidesExit && (exitCode === 0 || wrapperZeroPattern.test(text));
}

// A non-zero exit code is a failure. A zero one is the shell line's, not necessarily the gate's
// (`gate; echo; tail` exits with the tail's status), so the output's own verdict comes first and
// the zero decides only when the output gives none (Morticia and Roger on deeper's Director run,
// iteration 038).
function shellLineStatus({ exitCode, text }: LineResult): FinalCheckStatus | undefined {
	if (exitCode !== undefined && exitCode !== 0) return 'failed';
	return finalCheckStatusFromOutput(text) ?? (exitCode === 0 ? 'passed' : undefined);
}

/** What a shell line's result says about a check that one of its steps runs. */
function readCheck(check: CheckName, step: ShellStep, line: LineResult): CheckResult {
	const status = shellLineStatus(line);
	// The check may have run and passed, or not run at all.
	if (status === 'failed') return namesAnotherStep(check, line) ? 'unknown' : 'failed';
	if (provesPass(step, line)) return 'passed';
	if (showsOwnFailure(check, line.text)) return 'failed';
	if (!canTell(check, step, line)) return readPrintedExit(step, line);
	// Claude Code sends no exit code for a command that worked, so this may be the green run after a
	// repair. It proves no pass, but an earlier failure no longer holds.
	return status ?? 'clear';
}

/** Record what a shell line's result says about each check the line runs. */
export function recordFinalChecks(
	checks: FinalCheckSummary,
	command: string,
	text: string,
	exitCode: number | undefined,
): void {
	const runs = classifyFinalChecks(command);
	const line: LineResult = { command, exitCode, runs, text };
	for (const { check, step } of runs) {
		// The full gate owns every failure: its output names the step that failed inside it, and a
		// missed gate failure costs more than a wrong one. Without a verdict it changes nothing.
		const result = step
			? readCheck(check, step, line)
			: (shellLineStatus(line) ?? checks[check]);
		if (result === 'passed' || result === 'failed') checks[check] = result;
		else takeBack(checks, check, result === 'clear' ? 'failed' : 'passed');
	}
}

/** An unknown result proves nothing: an earlier failure stands, and an earlier pass no longer holds. */
function takeBack(checks: FinalCheckSummary, check: CheckName, earlier: FinalCheckStatus): void {
	if (checks[check] === earlier) delete checks[check];
}
