import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { DiarySkippedFile } from '../../frontend/src/api/types/diary.ts';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

// The notice that names diary files the last scan couldn't read (diary-frontmatter-parse-failure-
// is-reported), in the shape Jimmy set at #98938 and #98949.
function renderNotice(skipped: DiarySkippedFile[], showProject: boolean): string {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { DiaryUnreadableNotice } from './src/components/shared/diary/DiaryUnreadableNotice.tsx';",
		`const props = ${JSON.stringify({ showProject, skipped })};`,
		'console.log(JSON.stringify(renderToStaticMarkup(createElement(DiaryUnreadableNotice, props))));',
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as string;
}

function file(project: string, day: number): DiarySkippedFile {
	return {
		path: `.aidd/diary/2026/06/${String(day)}.md`,
		project,
		reason: 'Markdown content has invalid YAML frontmatter: unexpected character',
	};
}

describe('DiaryUnreadableNotice', () => {
	test('renders nothing when every diary file was read', () => {
		expect(renderNotice([], true)).toBe('');
	});

	test('one file: a status region in the singular, with its path and reason', () => {
		const html = renderNotice([file('alpha', 12)], false);
		expect(html).toContain('role="status"');
		expect(html).toContain('1 diary file could not be read.');
		expect(html).toContain('font-mono');
		expect(html).toContain('invalid YAML frontmatter');
		expect(html).not.toContain('alpha ·');
	});

	test('the all-projects view names each project, so equal paths stay distinct', () => {
		const html = renderNotice([file('alpha', 12), file('beta', 12)], true);
		expect(html).toContain('2 diary files could not be read.');
		expect(html).toContain('alpha · ');
		expect(html).toContain('beta · ');
	});

	test('more than three files: the first three, then a native disclosure for the rest', () => {
		const html = renderNotice(
			[1, 2, 3, 4, 5].map((day) => file('alpha', day)),
			false,
		);
		expect(html).toContain('5 diary files could not be read.');
		expect(html).toContain('<details');
		expect(html).toContain('Show 2 more');
		expect(html.indexOf('<details')).toBeGreaterThan(html.indexOf('3.md'));
		expect(html.indexOf('4.md')).toBeGreaterThan(html.indexOf('<details'));
	});
});
