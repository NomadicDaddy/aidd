import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { claudeCoAuthors, creditsClaude } from '../../shared/src/runs/co-authors.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { commitFile, git, initProject } from '../cli/_helpers/held-run-fixture.ts';

describe('a line that credits Claude', () => {
	test.each([
		'Co-Authored-By: Claude <noreply@anthropic.com>',
		'co-authored-by: Claude',
		'  Co-authored-by : "Claude Opus 5.6 (1M context)" <a@example.com>',
		'Co-Authored-By: Claude-Code <a@example.com>',
		'Co-Authored-By: claude[bot] <a@example.com>',
		'Co-Authored-By: Claude 5 <a@example.com>',
		'Co-Authored-By: Somebody <somebody@mail.anthropic.com>',
	])('is known: %s', (line) => {
		expect(creditsClaude(line)).toBe(true);
	});

	test.each([
		'Co-Authored-By: Claude Monet <claude@example.com>',
		'Co-Authored-By: Claudette <c@example.com>',
		'Co-Authored-By: Claude Codeur <c@example.com>',
		'Co-Authored-By: A Person <a@anthropic.com.example.org>',
		'Written with Claude',
		'The rule: Co-Authored-By: Claude is refused',
	])('is not seen in: %s', (line) => {
		expect(creditsClaude(line)).toBe(false);
	});
});

describe('the commits of a branch', () => {
	test('name each one that credits Claude, and no earlier one', async () => {
		const dir = await initProject(await testTempDir('co-authors-'));
		const credit = 'Co-Authored-By: Claude <noreply@anthropic.com>';
		await git(dir, ['commit', '--allow-empty', '-q', '-m', 'before', '-m', credit]);
		const base = await git(dir, ['rev-parse', 'HEAD']);
		await git(dir, [
			'commit',
			'--allow-empty',
			'-q',
			'-m',
			'credited',
			'-m',
			'Why.',
			'-m',
			credit,
		]);
		const commit = await git(dir, ['rev-parse', 'HEAD']);
		const head = await commitFile(dir, 'plain.txt', 'plain\n');
		expect(await claudeCoAuthors(dir, base, head)).toEqual([
			{ commit, line: credit, subject: 'credited' },
		]);
		expect(await claudeCoAuthors(dir, commit, head)).toEqual([]);
	}, 30_000);

	test('are unknown, not free of it, when git can’t read them', async () => {
		const dir = await initProject(await testTempDir('co-authors-'));
		expect(await claudeCoAuthors(dir, 'nothing', 'HEAD')).toBeUndefined();
		expect(await claudeCoAuthors(join(dir, 'gone'), 'HEAD', 'HEAD')).toBeUndefined();
	}, 30_000);
});
