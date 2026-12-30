import type { AgentEvent } from 'aidd-shared/backends/types';

import { describe, expect, test } from 'bun:test';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { finalCheckStatusFromOutput } from '../../cli/src/orchestrator/details/classification.ts';
import { extractIterationDetails } from '../../cli/src/orchestrator/details.ts';

// deeper's Director run (2026-10-23, run_1792733778239, iteration 038) recorded
// finalChecks.smokeQc as passed for a gate that failed: the agent ran
// `bun run smoke:qc > tmp/qc-full.log 2>&1; echo "exit: $?"; tail -6 tmp/qc-full.log`, whose
// output ends with bun's own failure and then the wrapper's `[exit code: 0]` for the tail (Roger
// mail 938eb550, Morticia mail 479a44ed). These are that run's output shapes.

const FAILED_FULL_GATE = [
	'exit: 1',
	'',
	"3 step(s) failed for mode 'qc':",
	'  [FAIL] Verify the first successful inventory queues integrity once',
	'  [FAIL] Verify scoped capture requests, API keys, saved plan revisions',
	'  [FAIL] Template drift check',
	'error: script "smoke:qc" exited with code 1',
	'',
	'[exit code: 0]',
].join('\n');

const FAILED_FAST_GATE = [
	"  Type 'Element' is not assignable to type 'string'.",
	'[FAIL] Typecheck (exit code 1)',
	'error: script "smoke:qc:fast" exited with code 1',
	'',
	'[exit code: 0]',
].join('\n');

const PASSING_GATE_WITH_NEGATIVE_FIXTURE = [
	'[FAIL] --only nope matched no target in any group, so nothing was compared.',
	'[PASS] test:shared-core 4.1s',
	'[PASS] build:analyze 21.3s',
	'',
	'[exit code: 0]',
].join('\n');

function smokeQcResult(result: string, exitCode?: number): AgentEvent[] {
	return [
		{
			args: { command: 'bun run smoke:qc > tmp/qc.log 2>&1; tail -6 tmp/qc.log' },
			tool: 'bash',
			type: 'tool_call',
		},
		{
			result,
			tool: 'bash',
			type: 'tool_result',
			...(exitCode === undefined ? {} : { exitCode }),
		},
	];
}

describe('a final check reads the gate, not the wrapper', () => {
	test('the failed full gate and the failed fast gate read as failed', () => {
		expect(finalCheckStatusFromOutput(FAILED_FULL_GATE)).toBe('failed');
		expect(finalCheckStatusFromOutput(FAILED_FAST_GATE)).toBe('failed');
	});

	test('a passing gate stays passed despite an earlier negative-fixture [FAIL] line', () => {
		expect(finalCheckStatusFromOutput(PASSING_GATE_WITH_NEGATIVE_FIXTURE)).toBe('passed');
	});

	// Morticia #19774: `smoke:qc > log 2>&1; echo "exit: $?"` with no tail prints only the echo
	// and then the wrapper's zero.
	test('an echoed `exit: N` after a redirected gate is the gate verdict', () => {
		expect(finalCheckStatusFromOutput('exit: 1\n\n[exit code: 0]')).toBe('failed');
		expect(finalCheckStatusFromOutput('exit: 0\n\n[exit code: 0]')).toBe('passed');
	});

	test('[FAIL] and [PASS] markers followed by a name are recognised', () => {
		expect(finalCheckStatusFromOutput('[FAIL] check:function-size')).toBe('failed');
		expect(finalCheckStatusFromOutput('[PASS] build:analyze 18.6s')).toBe('passed');
	});

	test('a non-zero wrapper exit is a failure, and a bare zero one is a pass', () => {
		expect(finalCheckStatusFromOutput('[PASS] lint\n[exit code: 2]')).toBe('failed');
		expect(finalCheckStatusFromOutput('$ tsc --noEmit\nExit code: 0')).toBe('passed');
		expect(finalCheckStatusFromOutput('no verdict here')).toBeUndefined();
	});

	test('iteration details record the failed gate whether or not the backend sends an exit code', () => {
		for (const exitCode of [undefined, 0]) {
			const details = extractIterationDetails(
				smokeQcResult(FAILED_FULL_GATE, exitCode),
				orchestratorExitCodes.success,
			);
			expect(details.summary.finalChecks).toEqual({ smokeQc: 'failed' });
		}
	});

	test('a structured zero exit with no verdict in the output is still a pass', () => {
		const details = extractIterationDetails(
			smokeQcResult('[OK] lint\n[OK] typecheck', 0),
			orchestratorExitCodes.success,
		);
		expect(details.summary.finalChecks).toEqual({ smokeQc: 'passed' });
	});
});

type ShellLine = [command: string, result: string, exitCode?: number];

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

// keep.md's run_1798612378458 (iteration 280) read "check failed" for the type check and the
// format, although both were green: a test later in the same shell line had failed.
describe('a failure in a shell line is charged to the step it names', () => {
	const otherFailed = 'error: script "test" exited with code 1';

	test.each([
		['bun run typecheck; bun run test', otherFailed],
		[
			'bun run typecheck && bun run lint',
			'Exit code 1\nerror: script "lint" exited with code 1',
		],
		['bunx prettier --write src; bun check.ts', '[FAIL] inbox-1200: column 3 too high'],
		['bun run build && bun run test', `Exit code 1\n389-${otherFailed}`],
		[
			`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command 'bun run typecheck && bun run test'`,
			`Exit code 1\n${otherFailed}`,
		],
		[`bash -lc "bun run typecheck && bun run test"`, otherFailed],
	])('%s says nothing about its check', (command, result) => {
		expect(checksOf([command, result])).toEqual({});
	});

	test.each([
		['typecheck', 'bun run typecheck', 'error: script "typecheck" exited with code 2'],
		['typecheck', 'bunx tsc', 'a.ts(1,2): error TS2322: no'],
		['typecheck', 'bun run typecheck', '[FAIL] Typecheck (exit code 1)'],
		['format', 'bunx prettier --check src', '[warn] Code style issues found in 2 files.'],
		['format', 'bunx prettier --write src', '[error] src/a.ts: SyntaxError: no'],
		['build', 'bun run build', 'error: script "build:frontend" exited with code 1'],
	])('%s stays failed when %s failed as well', (check, command, own) => {
		expect(checksOf([`${command}; bun run test`, `${own}\n${otherFailed}`])).toEqual({
			[check]: 'failed',
		});
	});

	test('a failure that names nothing belongs to the check', () => {
		expect(checksOf(['bun run typecheck; tail log', 'exit: 1'])).toEqual({
			typecheck: 'failed',
		});
		expect(checksOf(['bun run format', 'Exit code 1', 1])).toEqual({ format: 'failed' });
	});

	test.each([
		'npm run typecheck',
		'npm run typecheck 2>&1',
		'npm run typecheck &> types.log',
		'npm run typecheck;',
		'npm run typecheck ;\n',
		'npm run typecheck &',
		'npm run typecheck -- --project "a & b; c"',
		"npm run typecheck -- --project 'a|b'",
		'npm run typecheck \\\n  --silent',
		'npm run typecheck 2>&1 | tail -20',
		'cd frontend && npm run typecheck',
		`pwsh -Command 'Set-Location frontend; npm run typecheck | Select-Object -Last 20'`,
	])('a check alone in its line owns every failure there: %j', (command) => {
		expect(checksOf([command, '[FAIL] types: 3 errors', 2])).toEqual({ typecheck: 'failed' });
	});

	test('it takes back an earlier pass, and leaves an earlier failure', () => {
		const line: ShellLine = ['bun run typecheck; bun run test', otherFailed];
		expect(checksOf(['bun run typecheck', '', 0], line)).toEqual({});
		expect(checksOf(['bun run typecheck', '', 2], line)).toEqual({ typecheck: 'failed' });
	});

	// keep.md's iterations 286 and 292: a type error was repaired, and the green type check after it
	// printed no verdict, as Claude Code sends no exit code for a command that worked.
	test('a later run of the check without a failure takes back an earlier failure', () => {
		const failed: ShellLine = ['bun run typecheck', 'a.ts(1,2): error TS2322: no\nExit code 2'];
		expect(checksOf(failed, ['bun run typecheck; git status', '$ tsc --noEmit'])).toEqual({});
		expect(checksOf(failed, ['git status', 'clean'])).toEqual({ typecheck: 'failed' });
		expect(
			checksOf(failed, ['bun run typecheck | head -40', 'a.ts(1,2): error TS2322: no']),
		).toEqual({ typecheck: 'failed' });
	});

	// Roger #127015: looking into the log of a failed build is no new build.
	test.each([
		'rg "vite build" build.log',
		'grep -n "bun run build" build.log | head -5',
		'cat build.log; git log --grep="vite build"',
		'grep build:frontend package.json; rg -n vite build.log; sed -n 1,5p vite build',
		"cat > notes.md <<'EOF'\nThen run\nbun run build\nEOF",
		`pwsh -Command 'Select-String "vite build" build.log'`,
	])('a command that only mentions the check leaves its failure: %j', (command) => {
		const failed: ShellLine = ['bun run build', 'Exit code 1\nerror during build'];
		expect(checksOf(failed, [command, 'vite build --mode production'])).toEqual({
			build: 'failed',
		});
	});

	test.each([
		'bun run build',
		'cd frontend && bun run build | tail -5',
		'CI=1 timeout 300 bun run build; git status',
		'(bun run build)',
		"cat > a.ts <<'EOF'\nx\nEOF\nbun run build",
		`bash -lc "bun run build && git status"`,
		`"C:\\WINDOWS\\system32\\cmd.exe" /c 'bun run build'`,
	])('the check run once more takes it back: %j', (command) => {
		const failed: ShellLine = ['bun run build', 'Exit code 1\nerror during build'];
		expect(checksOf(failed, [command, 'built in 3.1s'])).toEqual({});
	});

	test('a full gate without a verdict leaves its earlier failure', () => {
		expect(
			checksOf(['bun run smoke:qc', 'Exit code 1'], ['bun run smoke:qc > qc.log &', '']),
		).toEqual({ smokeQc: 'failed' });
	});

	test('the full gate stays failed whatever step its output names', () => {
		expect(checksOf(['bun run smoke:qc; tail log', otherFailed])).toEqual({
			smokeQc: 'failed',
		});
	});
});
