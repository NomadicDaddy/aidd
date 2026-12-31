import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { aiCoAuthors, creditedAi } from '../../shared/src/runs/co-authors.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { commitFile, git, initProject } from '../cli/_helpers/held-run-fixture.ts';

describe('a line that credits an AI', () => {
	test.each([
		['Codex', 'Codex <noreply@openai.com>'],
		['Codex', 'OpenAI Codex <a@example.com>'],
		['Copilot', 'Copilot <175728472+Copilot@users.noreply.github.com>'],
		['Copilot', 'GitHub Copilot <a@example.com>'],
		['Cursor', 'Cursor <cursoragent@cursor.com>'],
		['Devin', 'Devin AI <158243242+devin-ai-integration[bot]@users.noreply.github.com>'],
		['Gemini', 'gemini-code-assist[bot] <a@example.com>'],
		['Gemini', 'Assist <1+gemini-code-assist[bot]@users.noreply.github.com>'],
		['Gemini', 'Gemini CLI <a@example.com>'],
		['Gemini', 'Gemini <a@example.com>'],
	])('names %s in: %s', (ai, credit) => {
		expect(creditedAi(`Co-authored-by: ${credit}`)).toBe(ai);
	});

	test.each([
		'Co-Authored-By: Claude <noreply@anthropic.com>',
		'co-authored-by: Claude',
		'  Co-authored-by : "Claude Opus 5.6 (1M context)" <a@example.com>',
		'Co-Authored-By: Claude-Code <a@example.com>',
		'Co-Authored-By: claude[bot] <a@example.com>',
		'Co-Authored-By: Claude 5 <a@example.com>',
		'Co-Authored-By: Somebody <somebody@mail.anthropic.com>',
	])('names Claude in: %s', (line) => {
		expect(creditedAi(line)).toBe('Claude');
	});

	test.each([
		'Co-Authored-By: Claude Monet <claude@example.com>',
		'Co-Authored-By: Claudette <c@example.com>',
		'Co-Authored-By: Claude Codeur <c@example.com>',
		'Co-Authored-By: A Person <a@anthropic.com.example.org>',
		'Co-Authored-By: Devin Booker <devin@example.com>',
		'Co-Authored-By: Gemini Ganesan <g@example.com>',
		'Co-Authored-By: A Person <person@openai.com>',
		'Co-Authored-By: Release Engineering <gemini-cli-maintainer@example.com>',
		'Co-Authored-By: Release Engineering <gemini-code-assist[bot]@example.com>',
		'Written with Claude',
		'The rule: Co-Authored-By: Claude is refused',
	])('is not seen in: %s', (line) => {
		expect(creditedAi(line)).toBeUndefined();
	});
});

describe('the commits of a branch', () => {
	test('name each one that credits an AI, and no earlier one', async () => {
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
		expect(await aiCoAuthors(dir, base, head)).toEqual([
			{ ai: 'Claude', commit, line: credit, subject: 'credited' },
		]);
		expect(await aiCoAuthors(dir, commit, head)).toEqual([]);
	}, 30_000);

	test('are unknown, not free of it, when git can’t read them', async () => {
		const dir = await initProject(await testTempDir('co-authors-'));
		expect(await aiCoAuthors(dir, 'nothing', 'HEAD')).toBeUndefined();
		expect(await aiCoAuthors(join(dir, 'gone'), 'HEAD', 'HEAD')).toBeUndefined();
	}, 30_000);
});
