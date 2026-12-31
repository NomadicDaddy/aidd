import { describe, expect, test } from 'bun:test';

import { parseLandArgs } from '../../cli/src/commands/land-args.ts';

const head = 'a'.repeat(40);
const tip = 'b'.repeat(40);
const base = ['--project-dir', 'D:/p', '--run', 'r1'];

describe('aidd land arguments', () => {
	test('a check takes the project and run alone', () => {
		expect(parseLandArgs(base)).toEqual({ action: 'check', projectDir: 'D:/p', runId: 'r1' });
	});

	test('an apply takes the head and the expected ref the check printed', () => {
		const args = [...base, '--apply', '--head', head, '--expect-ref', `refs/heads/main=${tip}`];
		expect(parseLandArgs(args)).toEqual({
			action: 'apply',
			expectHead: head,
			expectRef: { ref: 'refs/heads/main', tip },
			projectDir: 'D:/p',
			runId: 'r1',
		});
	});

	test('a settle takes the head and each file to keep, at the hash the check printed', () => {
		const hash = 'c'.repeat(64);
		const keeps = ['--keep', `a=b.md=${hash}`, '--keep', 'gone.md=absent'];
		expect(parseLandArgs([...base, '--settle', '--head', head, ...keeps])).toEqual({
			action: 'settle',
			expectHead: head,
			keep: new Map([
				['a=b.md', hash],
				['gone.md', 'absent'],
			]),
			projectDir: 'D:/p',
			runId: 'r1',
		});
	});

	test('a close takes the session and why it will not come back', () => {
		const args = [...base, '--close-session', 's1', '--reason', ' web is gone '];
		expect(parseLandArgs(args)).toEqual({
			action: 'close',
			projectDir: 'D:/p',
			reason: 'web is gone',
			runId: 'r1',
			sessionId: 's1',
		});
	});

	test('a completing takes the head that landed', () => {
		expect(parseLandArgs([...base, '--complete', '--head', head])).toEqual({
			action: 'complete',
			expectHead: head,
			projectDir: 'D:/p',
			runId: 'r1',
		});
	});

	test.each([
		[[...base, '--close-session', 's1'], '--close-session needs a --reason'],
		[[...base, '--close-session', 's1', '--reason', ' '], '--close-session needs a --reason'],
		[[...base, '--reason', 'x'], '--reason goes with --close-session'],
		[[...base, '--close-session', '../s', '--reason', 'x'], 'is not a session id'],
		[[...base, '--close-session', 's1', '--reason', 'x', '--apply'], 'give it alone'],
		[
			[...base, '--close-session', 's1', '--reason', 'x', '--keep', 'a=absent'],
			'give it alone',
		],
		[[...base.slice(2)], '--project-dir and --run are required'],
		[[...base, '--apply'], '--apply needs --head and --expect-ref'],
		[[...base, '--head', head], '--head and --expect-ref go with --apply'],
		[
			[...base, '--apply', '--head', 'abc', '--expect-ref', `refs/heads/main=${tip}`],
			'full commit sha',
		],
		[
			[...base, '--apply', '--head', head, '--expect-ref', `main=${tip}`],
			'<refs/heads/branch>=<full sha>',
		],
		[['--project-dir', 'D:/p', '--run', '../escape'], 'is not a run id'],
		[[...base, '--run', 'r2'], 'given once'],
		[[...base, '--force'], 'unknown argument --force'],
		[[...base, '--settle'], '--settle needs --head'],
		[[...base, '--complete'], '--complete needs --head'],
		[[...base, '--complete', '--apply', '--head', head], 'separate steps'],
		[[...base, '--close-session', 's1', '--reason', 'x', '--complete'], 'give it alone'],
		[[...base, '--settle', '--apply', '--head', head], 'separate steps'],
		[[...base, '--settle', '--head', head, '--keep', 'a.md'], '--keep takes'],
		[[...base, '--keep', 'a.md=absent'], '--keep goes with --settle'],
		[
			[...base, '--settle', '--head', head, '--keep', 'a=absent', '--keep', 'a=absent'],
			'names a twice',
		],
	])('refuses %j', (argv, message) => {
		expect(String(parseLandArgs(argv))).toContain(message);
	});
});
