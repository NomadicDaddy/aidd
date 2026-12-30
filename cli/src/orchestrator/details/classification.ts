import type { FinalCheckStatus, FinalCheckSummary, IterationErrorType } from './types.ts';

export function classifyErrorText(text: string): IterationErrorType | undefined {
	if (commandOutputPassed(text)) return undefined;
	if (
		/\berror TS\d{3,5}\b|TypeScript (?:compilation )?(?:failed|error)|typecheck failed/i.test(
			text,
		)
	) {
		return 'typescript';
	}
	if (
		/\b(?:eslint|biome|lint(?:ing)?) (?:failed|error|found \d+ problems?)\b|✖ \d+ problems? \(\d+ errors?/i.test(
			text,
		)
	) {
		return 'lint';
	}
	if (
		/\bbuild (?:failed|error)|(?:webpack|rollup|vite|bun) build[^\n]*(?:failed|error)/i.test(
			text,
		)
	) {
		return 'build';
	}
	if (/timeout|timed out/i.test(text)) return 'timeout';
	if (/EACCES|permission denied|EPERM/i.test(text)) return 'permission';
	return undefined;
}

// The exit status a backend appends for the whole shell line. For `gate; echo; tail` it is the
// tail's, so a zero here says nothing about the gate and only a non-zero one is a verdict.
const wrapperExitPattern = /^\s*(?:Exit code|\[exit code):?\s*(\d+)\]?\s*$/i;
// A marker is followed by a space or the line end: `\[FAIL\]\b` never matched `[FAIL] name`,
// because there is no word boundary between `]` and a space. A bare `exit: N` line is an agent's
// `echo "exit: $?"` after a redirected gate, so it carries the gate's own status (Morticia #19774).
const failedLinePattern =
	/^\s*\[FAIL\](?=\s|$)|^\s*exit:\s*(?!0\b)\d+\s*$|\bexited with code\s+(?!0\b)\d+\b|\b\d+ step\(s\) failed\b|\(exit\s+(?!0\b)\d+\)|\bexit status\s+(?!0\b)\d+\b/i;
const passedLinePattern =
	/^\s*\[PASS\](?=\s|$)|^\s*exit:\s*0\s*$|\bexited with code 0\b|\(exit\s+0\)|\bexit status\s+0\b|\bcompleted successfully\b|\bqc passed\b/i;

type LineVerdict = 'failed' | 'passed' | 'wrapper-zero' | undefined;

function lineVerdict(line: string): LineVerdict {
	const wrapper = wrapperExitPattern.exec(line);
	if (wrapper) return wrapper[1] === '0' ? 'wrapper-zero' : 'failed';
	if (failedLinePattern.test(line)) return 'failed';
	return passedLinePattern.test(line) ? 'passed' : undefined;
}

/**
 * The output's own verdict: its last verdict-bearing line decides, read from the end. Passing gate
 * output can carry [FAIL] lines from negative fixtures earlier on, so no single line anywhere may
 * decide; the runner's closing summary is last. A trailing zero wrapper exit is skipped (deeper's
 * Director run, iteration 038: `smoke:qc …; echo; tail` failed with `exited with code 1` and still
 * ended `[exit code: 0]`), and counts as a pass only when nothing else in the output gives one.
 */
function outputVerdict(text: string): 'failed' | 'passed' | undefined {
	const lines = text.split('\n');
	let wrapperZero = false;
	for (let index = lines.length - 1; index >= 0; index--) {
		const verdict = lineVerdict(lines[index] ?? '');
		if (verdict === 'wrapper-zero') wrapperZero = true;
		else if (verdict !== undefined) return verdict;
	}
	return wrapperZero ? 'passed' : undefined;
}

function commandOutputPassed(text: string): boolean {
	return outputVerdict(text) === 'passed';
}

export function commandOutputFailed(text: string): boolean {
	return outputVerdict(text) === 'failed';
}

/** Whether the output carries a definitive pass/fail verdict for the command that produced it.
 * Backends that surface no exit code and no [PASS]/[FAIL] marker leave failure undetectable, which
 * is a different state from "the command demonstrably succeeded" — see gateCommands. */
export function commandStatusKnown(text: string): boolean {
	return commandOutputPassed(text) || commandOutputFailed(text);
}

export function classifyFinalCheckCommand(command: string): keyof FinalCheckSummary | undefined {
	if (/\b(?:bun|npm|pnpm|yarn)\s+run\s+smoke:qc\b/i.test(command)) return 'smokeQc';
	if (/\b(?:bun|npm|pnpm|yarn)\s+run\s+typecheck\b|\btsc\b/i.test(command)) {
		return 'typecheck';
	}
	if (
		/\b(?:bun|npm|pnpm|yarn)\s+run\s+(?:build|build:frontend)\b|\bvite build\b/i.test(command)
	) {
		return 'build';
	}
	if (/\b(?:bun|npm|pnpm|yarn)\s+run\s+format\b|\bprettier\b/i.test(command)) {
		return 'format';
	}
	return undefined;
}

export function finalCheckStatusFromOutput(text: string): FinalCheckStatus | undefined {
	return outputVerdict(text);
}

const namedFailurePattern = /\bscript "[^"]+" exited with code (?!0\b)\d|\[FAIL\]\s/i;

// How each check names its own failure. The full gate has none: its output names the step that
// failed inside it, and a missed gate failure costs more than a wrong one.
const ownFailurePatterns: Partial<Record<keyof FinalCheckSummary, RegExp>> = {
	build: /(?:\bscript "|\[FAIL\]\s+)build|\bbuild failed\b|\berror during build\b/i,
	format: /(?:\bscript "|\[FAIL\]\s+)format|\bcode style issues\b|^\[error\] /im,
	typecheck: /(?:\bscript "|\[FAIL\]\s+)type-?check|\berror TS\d/i,
};

// Codex hands over the whole line as one quoted argument of its shell.
const shellWrapperPattern = /^[^'\n]{0,200}?\s-(?:Command|l?c)\s+(['"])([\s\S]*)\1\s*$/i;

// No second command starts in quoted text, with a redirect (`2>&1`, `&> log`), with a continued
// line, or with what ends the line. A step into a folder before the check and a pipe that only
// shortens its output belong to the check.
function runsSeveralCommands(command: string): boolean {
	const line = shellWrapperPattern.exec(command)?.[2] ?? command;
	const bare = line
		.replace(/'[^'\n]*'|"[^"\n]*"|\d?>&\d|&>|\\\n/g, ' ')
		.replace(/^\s*(?:cd|Set-Location)\s[^;&|\n]*(?:&&|;)/i, '')
		.replace(/\|\s*(?:tail|head|Select-Object)\b[^;&|\n]*/gi, '');
	return /[;&|\n]\s*[^;&|\s]/.test(bare);
}

/** Whether a failed shell line blames another step only: `typecheck; test` whose test failed says
 * nothing about the type check. A failure that names no step belongs to the check, and so does
 * every failure of a line that runs nothing else. */
export function failureNamesAnotherStep(
	check: keyof FinalCheckSummary,
	command: string,
	text: string,
): boolean {
	if (!runsSeveralCommands(command)) return false;
	return namedFailurePattern.test(text) && showsNoOwnFailure(check, text);
}

/** Whether the output holds no failure of the check's own. Never true of the full gate. */
export function showsNoOwnFailure(check: keyof FinalCheckSummary, text: string): boolean {
	const own = ownFailurePatterns[check];
	return own !== undefined && !own.test(text);
}

export function commandMatchesErrorType(command: string, type: IterationErrorType): boolean {
	if (type === 'typescript') return /\b(?:typecheck|type-check|tsc)\b/i.test(command);
	if (type === 'lint') return /\b(?:lint|eslint|biome)\b/i.test(command);
	if (type === 'build') return /\b(?:build|webpack|rollup|vite)\b/i.test(command);
	return type === 'permission' || type === 'timeout';
}

const maxProviderMessageUnwrapDepth = 5;

export function providerErrorText(meta: unknown, depth = 0): string | undefined {
	if (typeof meta === 'string') return unwrapProviderMessage(meta, depth);
	if (typeof meta !== 'object' || meta === null) return undefined;
	const message = firstProviderString(meta, [
		['result'],
		['error', 'message'],
		['message'],
		['stderr'],
	]);
	if (message) return unwrapProviderMessage(message, depth);
	try {
		return JSON.stringify(meta);
	} catch {
		return undefined;
	}
}

// Backends (e.g. codex) nest the human-readable message inside JSON-encoded
// strings, sometimes several layers deep: {message: '{"error":{"message":"..."}}'}.
function unwrapProviderMessage(text: string, depth: number): string {
	const trimmed = text.trim();
	if (depth >= maxProviderMessageUnwrapDepth) return trimmed;
	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return trimmed;
	try {
		const inner = providerErrorText(JSON.parse(trimmed), depth + 1);
		return inner ?? trimmed;
	} catch {
		return trimmed;
	}
}

// The stream parsers emit a generic {exitCode, stderr} provider error when the
// backend process exits non-zero; it carries no diagnosis of its own and must
// not displace a real provider error seen earlier in the same iteration.
export function isProviderExitFallbackMeta(meta: unknown): boolean {
	if (typeof meta !== 'object' || meta === null) return false;
	const record = meta as Record<string, unknown>;
	if (!('exitCode' in record)) return false;
	return !('message' in record) && !('error' in record) && !('result' in record);
}

function firstProviderString(value: unknown, paths: string[][]): string | undefined {
	for (const path of paths) {
		let current = value;
		for (const segment of path) {
			if (typeof current !== 'object' || current === null || !(segment in current)) {
				current = undefined;
				break;
			}
			current = (current as Record<string, unknown>)[segment];
		}
		if (typeof current === 'string' && current.trim()) return current;
	}
	return undefined;
}

export function requestIdFromProviderText(text: string): string | undefined {
	return text.match(/Request ID:\s*([A-Za-z0-9_-]+)/i)?.[1];
}

export function cleanProviderMessage(text: string): string {
	return text.replace(/\s+/g, ' ').trim().slice(0, 500);
}
