import { describe, expect, test } from 'bun:test';

import { parseLandArgs } from '../../cli/src/commands/land-args.ts';

const head = 'a'.repeat(40);
const tip = 'b'.repeat(40);
const base = ['--project-dir', 'D:/p', '--run', 'r1'];

describe('aidd land arguments', () => {
	test('a check takes the project and run alone', () => {
		expect(parseLandArgs(base)).toEqual({ apply: false, projectDir: 'D:/p', runId: 'r1' });
	});

	test('an apply takes the head and the expected ref the check printed', () => {
		const args = [...base, '--apply', '--head', head, '--expect-ref', `refs/heads/main=${tip}`];
		expect(parseLandArgs(args)).toEqual({
			apply: true,
			expectHead: head,
			expectRef: { ref: 'refs/heads/main', tip },
			projectDir: 'D:/p',
			runId: 'r1',
		});
	});

	test.each([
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
	])('refuses %j', (argv, message) => {
		expect(String(parseLandArgs(argv))).toContain(message);
	});
});
