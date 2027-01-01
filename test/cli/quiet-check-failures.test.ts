import type { AgentEvent } from 'aidd-shared/backends/types';
import { describe, expect, test } from 'bun:test';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { extractIterationDetails } from '../../cli/src/orchestrator/details.ts';

// A failed check that says little was recorded as passed, or took back an earlier failure
// (Morticia #127028). Each line stands with what came before it.

type ShellLine = [command: string, result: string, exitCode?: number | undefined];

function checksOf(...lines: ShellLine[]): unknown {
	const events = lines.flatMap(([command, result, exitCode]): AgentEvent[] => [
		{ args: { command }, tool: 'bash', type: 'tool_call' },
		{
			result,
			tool: 'bash',
			type: 'tool_result',
			...(exitCode === undefined ? {} : { exitCode }),
		},
	]);
	return extractIterationDetails(events, orchestratorExitCodes.success).summary.finalChecks;
}

const TYPES_FAILED: ShellLine = ['bun run typecheck', 'a.ts(1,2): error TS2322: no\nExit code 2'];
const BUILD_FAILED: ShellLine = ['bun run build', 'Exit code 1\nerror during build'];
const DETAIL_ROWS =
	"  Type 'string' is not assignable to type 'number'.\n    Types of property 'x' are incompatible.";

describe('a line that ends with an error proves no pass of its checks', () => {
	test.each([
		['bunx prettier --check src; bun run test', 'error: script "test" exited with code 1', 1],
		['bunx tsc --noEmit; bun run test', '[PASS] unit\n[FAIL] browser', undefined],
		['bun run build; bun run lint', 'Exit code 1\n[FAIL] lint', undefined],
	] as const)('%s', (command, output, exitCode) => {
		expect(checksOf([command, output, exitCode])).toEqual({});
	});

	test('a check that shows its own failure is failed, also when a later step passed', () => {
		const output = 'a.ts(1,2): error TS2322: no\n[PASS] unit';
		expect(checksOf(['bunx tsc --noEmit; bun run test', output])).toEqual({
			typecheck: 'failed',
		});
		expect(checksOf(['bunx tsc --noEmit | tail -2', 'a.ts(1,2): error TS2322: no', 0])).toEqual(
			{ typecheck: 'failed' },
		);
	});
});

describe('a check whose output was sent away or shortened', () => {
	const unknown: ShellLine[] = [
		['bunx tsc --noEmit | tail -2', DETAIL_ROWS],
		['bunx tsc --noEmit | tail -2', DETAIL_ROWS, 0],
		['bunx tsc --noEmit | grep -c "error TS"', '3'],
		['bunx tsc --noEmit | grep -c "error TS"', '3', 0],
		['bun run typecheck > types.log', ''],
		['bun run typecheck &> types.log; echo done', 'done', 0],
		['bun run typecheck > types.log 2>&1; tail -2 types.log', DETAIL_ROWS, 0],
		['bun run typecheck > types.log &', '', 0],
		['bash -c "bunx tsc --noEmit" | tail -2', DETAIL_ROWS, 0],
	];

	test.each(unknown.map((line) => ({ line })))('is not passed: %j', ({ line }) => {
		expect(checksOf(line)).toEqual({});
		expect(checksOf(['bun run typecheck', '', 0], line)).toEqual({});
	});

	test.each(unknown.map((line) => ({ line })))('takes back no failure: %j', ({ line }) => {
		expect(checksOf(TYPES_FAILED, line)).toEqual({ typecheck: 'failed' });
	});

	test.each([
		// The line ends without an error only if the check did.
		['bun run typecheck > types.log', '', 0],
		['bun run typecheck > types.log 2>&1 && git status', 'clean', 0],
		['bun run typecheck > types.log', '[exit code: 0]', undefined],
		['bun run typecheck > types.log; echo "exit: $?"', 'exit: 0', undefined],
		[
			'bun run typecheck > types.log 2>&1; echo "EXIT=$?"',
			'EXIT=0\n\n[exit code: 0]',
			undefined,
		],
		// Nothing was cut from an empty output.
		['bun run typecheck 2>&1 | tail -5', '$ tsc --noEmit', 0],
		['bunx tsc --noEmit | tee types.log', '', 0],
	] as const)('is passed when its own result can be told: %s', (command, output, exitCode) => {
		expect(checksOf(TYPES_FAILED, [command, output, exitCode])).toEqual({
			typecheck: 'passed',
		});
	});

	test.each([
		['bun run typecheck > types.log 2>&1; echo "EXIT=$?"', 'EXIT=2\n\n[exit code: 0]'],
		['bunx tsc > types.log; echo "typecheck exit=$?"; cat types.log', 'typecheck exit=1\na.ts'],
		['bunx tsc > types.log; echo "TYPES_EXIT=$?"', 'TYPES_EXIT=1'],
		['bunx tsc > types.log; echo "types exit code: $?"', 'types exit code: 1'],
	])('is failed when its printed exit status says so: %s', (command, output) => {
		expect(checksOf([command, output])).toEqual({ typecheck: 'failed' });
	});

	test('the exit status printed behind a pipe is the reader of that pipe', () => {
		expect(
			checksOf(TYPES_FAILED, ['bunx tsc | grep -c TS2322; echo "exit: $?"', '3\nexit: 0']),
		).toEqual({ typecheck: 'failed' });
	});
});

// `$?` belongs to the step right before it, and what stands behind a bracket applies to every step
// inside (Roger #130378, Morticia #130387).
describe('a printed exit status and a bracket count only for what they belong to', () => {
	test.each([
		[
			'bun run typecheck > a.log; bun run build > b.log; echo "EXIT=$?"',
			'EXIT=0',
			undefined,
			{ build: 'passed', typecheck: 'failed' },
		],
		[
			'bun run typecheck > a.log 2>&1; tail -3 a.log; echo "EXIT=$?"',
			'Found 12 errors in 3 files.\nEXIT=0',
			undefined,
			{ typecheck: 'failed' },
		],
		[
			'{ bun run typecheck; bun run build; } > all.log 2>&1; echo done',
			'done',
			0,
			{ typecheck: 'failed' },
		],
		[
			'(bun run typecheck; bun run build) 2>&1 | tail -2',
			'built in 1.2s',
			0,
			{ build: 'passed', typecheck: 'failed' },
		],
		[
			'for d in a b; do bunx tsc -p $d; done | tail -1',
			'Found 2 errors.',
			0,
			{ typecheck: 'failed' },
		],
		[
			'bun run typecheck > a.log; rc=$?; bun run build > b.log; echo "EXIT=$?"',
			'EXIT=0',
			undefined,
			{ typecheck: 'failed' },
		],
		[
			'bun run typecheck > a.log & echo "EXIT=$?"',
			'EXIT=0',
			undefined,
			{ typecheck: 'failed' },
		],
	] as const)('an earlier failure stands: %s', (command, output, exitCode, expected) => {
		expect(checksOf(TYPES_FAILED, [command, output, exitCode])).toEqual(expected);
	});

	// It may not have run at all (Roger #130410, Morticia #130420).
	test.each([
		['true || bun run typecheck > t.log; echo "EXIT=$?"', 'EXIT=0', undefined],
		['(true || bun run typecheck > t.log); echo "EXIT=$?"', 'EXIT=0', undefined],
		['bash -c "true || bun run typecheck > t.log"; echo "EXIT=$?"', 'EXIT=0', undefined],
		['true || (git status; bun run typecheck)', 'clean', 0],
		['test -f x && bun run typecheck; echo done', 'done', 0],
		['(bun run build; bun run typecheck) 2>&1 | tail -1', '$ tsc --noEmit', 0],
		['bash -c "bun run build; bun run typecheck" | tail -1', '$ tsc --noEmit', 0],
		['if false; then bun run typecheck; fi', '', 0],
		['(if false; then bun run typecheck; fi)', '', 0],
		['if true; then if false; then git status; bun run typecheck; fi; fi', '', 0],
		['bash -c "if false; then bun run typecheck; fi"', '', 0],
		['for d in $dirs; do bun run typecheck; done', '', 0],
		['while read -r d; do cd $d; bun run typecheck; done', '', 0],
		['for d in $LIST; do\nbun run typecheck\ndone', '', 0],
		['for d in $LIST\ndo\n\tbun run typecheck | tail -1\ndone', '', 0],
		['while read d; do\nbun run typecheck\ndone > log.txt', '', 0],
		['if false\nthen\n  bun run typecheck\nfi', '', 0],
		['cd missing 2>/dev/null && bun run typecheck; true', '', 0],
		['cd missing >/dev/null 2>&1 && bun run typecheck; true', '', 0],
		['(cd missing && bun run typecheck) 2>/dev/null; true', '', 0],
		['{ cd missing && bun run typecheck; } 2>/dev/null; true', '', 0],
		['bash -c "cd missing && bun run typecheck" 2>/dev/null; true', '', 0],
		['! bun run typecheck > t.log; echo "EXIT=$?"', 'EXIT=0', undefined],
		['! (bun run typecheck > t.log); echo "EXIT=$?"', 'EXIT=0', undefined],
		['cd web && bun run typecheck > t.log; echo "EXIT=$?"', 'EXIT=1', undefined],
		['cd web && bunx tsc --noEmit; echo done', 'bash: cd: web: No such file\ndone', 0],
	] as const)(
		'a check that may have been skipped has no result: %s',
		(command, output, exitCode) => {
			expect(checksOf([command, output, exitCode])).toEqual({});
			expect(checksOf(TYPES_FAILED, [command, output, exitCode])).toEqual({
				typecheck: 'failed',
			});
		},
	);

	test('a check that was skipped has not failed', () => {
		const command = 'test -f x && bun run typecheck > t.log; echo "EXIT=$?"';
		expect(checksOf([command, 'EXIT=1'])).toEqual({});
		expect(checksOf([command, 'EXIT=0'])).toEqual({ typecheck: 'passed' });
		const inFolder = 'cd web && bun run typecheck > t.log; echo "EXIT=$?"';
		expect(checksOf([inFolder, 'EXIT=0'])).toEqual({ typecheck: 'passed' });
	});

	test('a check after a condition or a loop is read as before', () => {
		const command =
			'(if true; then git pull; fi); for d in a; do ls $d; done; bun run typecheck';
		expect(checksOf([command, '', 0])).toEqual({ typecheck: 'passed' });
		const failed = 'if true; then bunx tsc --noEmit; fi; echo done';
		expect(checksOf([failed, 'src/a.ts(1,2): error TS2322: no\ndone', 0])).toEqual({
			typecheck: 'failed',
		});
	});

	test('a green repair after another step takes back the failure', () => {
		expect(checksOf(TYPES_FAILED, ['git add . && bunx tsc --noEmit', ''])).toEqual({});
	});

	test('a search that finds nothing is no failed check', () => {
		const command = 'bunx tsc > a.log; grep TS a.log; echo "EXIT=$?"';
		expect(checksOf([command, 'EXIT=1'])).toEqual({});
	});

	test.each([
		['bun run typecheck > a.log; rc=$?; tail -3 a.log; echo "EXIT=$rc"', 'EXIT=0', undefined],
		['bash -c "bun run typecheck > a.log"; echo "EXIT=$?"', 'EXIT=0', undefined],
		['(cd web && bunx tsc --noEmit) 2>&1 | tail -3', '', 0],
		['(cd web && bunx tsc --noEmit)', '', 0],
	] as const)('the check it belongs to is passed: %s', (command, output, exitCode) => {
		expect(checksOf(TYPES_FAILED, [command, output, exitCode])).toEqual({
			typecheck: 'passed',
		});
	});
});

describe('two checks in one line', () => {
	test('a passing line takes back an earlier failure of both', () => {
		const command = 'bun run typecheck && bun run build';
		expect(checksOf(TYPES_FAILED, BUILD_FAILED, [command, 'built in 3.1s'])).toEqual({});
		expect(checksOf(TYPES_FAILED, BUILD_FAILED, [command, 'built in 3.1s', 0])).toEqual({
			build: 'passed',
			typecheck: 'passed',
		});
	});

	test('a failure goes to the check that shows it, or to both when none does', () => {
		const command = 'bun run typecheck; bun run build';
		expect(checksOf([command, 'error during build', 1])).toEqual({ build: 'failed' });
		expect(checksOf([command, 'Exit code 1', 1])).toEqual({
			build: 'failed',
			typecheck: 'failed',
		});
	});
});
