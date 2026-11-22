import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
	isAllowedSpecPath,
	specPathError,
} from '../../frontend/src/pages/projects/projectNewPanelUtils.ts';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

describe('project spec path validation', () => {
	test('accepts only absolute paths contained by a configured Windows root', () => {
		const roots = ['D:\\applications', 'C:\\work\\apps'];

		expect(isAllowedSpecPath(roots, 'D:\\applications\\aidd\\spec.md')).toBe(true);
		expect(isAllowedSpecPath(roots, 'd:/APPLICATIONS/aidd/../spec.md')).toBe(true);
		expect(isAllowedSpecPath(roots, 'D:\\applications-other\\spec.md')).toBe(false);
		expect(isAllowedSpecPath(roots, 'D:\\applications\\..\\outside\\spec.md')).toBe(false);
		expect(isAllowedSpecPath(roots, 'spec.md')).toBe(false);
	});

	test('preserves POSIX case and root boundaries', () => {
		expect(isAllowedSpecPath(['/srv/apps'], '/srv/apps/aidd/spec.md')).toBe(true);
		expect(isAllowedSpecPath(['/srv/apps'], '/srv/Apps/aidd/spec.md')).toBe(false);
		expect(isAllowedSpecPath(['/srv/apps'], '/srv/apps-old/spec.md')).toBe(false);
		expect(isAllowedSpecPath(['/'], '/srv/apps/aidd/spec.md')).toBe(true);
	});

	test('rejects an absolute path when no application root can contain it', () => {
		expect(isAllowedSpecPath([], 'D:\\applications\\aidd\\spec.md')).toBe(false);
		expect(isAllowedSpecPath(['/srv/apps'], 'D:\\applications\\aidd\\spec.md')).toBe(false);
	});
});

// remediation-20261122-create-lane-says-why-the-spec-path-is-refused: a refused path used to
// disable Create with nothing said (Phillip #62586).
describe('why a spec path is refused', () => {
	const roots = ['d:\\applications', 'E:\\work'];

	test('names the configured roots for a path outside them', () => {
		expect(specPathError(roots, 'F:\\elsewhere\\spec.md')).toBe(
			'Use the full path to a file inside an application root: d:\\applications, E:\\work.',
		);
		expect(specPathError(roots, 'spec.md')).toBe(
			'Use the full path to a file inside an application root: d:\\applications, E:\\work.',
		);
	});

	test('says no root is configured rather than naming an empty list', () => {
		expect(specPathError([], 'D:\\applications\\spec.md')).toBe(
			'No application root is configured, so a spec file cannot be used. Paste the text instead.',
		);
	});

	test('says nothing for an empty or allowed path, and agrees with the rule Create uses', () => {
		expect(specPathError(roots, '')).toBeNull();
		expect(specPathError(roots, '   ')).toBeNull();
		expect(specPathError(roots, 'D:\\applications\\lockstep\\spec.md')).toBeNull();
		for (const path of ['D:\\applications\\a.md', 'F:\\b.md', 'c.md', 'E:\\work\\c.md']) {
			expect(specPathError(roots, path) === null).toBe(isAllowedSpecPath(roots, path));
		}
	});

	test('the Spec field shows the message and marks the control invalid', () => {
		const render = (specKind: string): string => {
			const props = {
				lane: 'fresh',
				pathError:
					'Use the full path to a file inside an application root: d:\\applications.',
				setSpecKind: null,
				setSpecPath: null,
				setSpecText: null,
				specKind,
				specPath: 'F:\\elsewhere\\spec.md',
				specText: '',
			};
			const script = [
				"import { createElement } from 'react';",
				"import { renderToStaticMarkup } from 'react-dom/server';",
				"import { ProjectSpecField } from './src/pages/projects/ProjectSpecField.tsx';",
				`const props = ${JSON.stringify(props)};`,
				'for (const key of ["setSpecKind", "setSpecPath", "setSpecText"]) props[key] = () => {};',
				'console.log(renderToStaticMarkup(createElement(ProjectSpecField, props)));',
			].join('\n');
			const result = Bun.spawnSync([process.execPath, '-e', script], {
				cwd: FRONTEND_ROOT,
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			});
			if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
			return new TextDecoder().decode(result.stdout);
		};

		const path = render('path');
		// The textbox itself carries the state, not only the group around the mode switch (Roger
		// #62627): it is invalid, and its description resolves to the element holding the message.
		const input = /<input\b[^>]*>/.exec(path)?.[0] ?? '';
		expect(input).toContain('aria-invalid="true"');
		const describedBy = /aria-describedby="([^"]+)"/.exec(input)?.[1]?.split(' ') ?? [];
		const message = /<p\b[^>]*\bid="([^"]+)"[^>]*role="alert"[^>]*>([^<]*)<\/p>/.exec(path);
		expect(message?.[2]).toBe(
			'Use the full path to a file inside an application root: d:\\applications.',
		);
		expect(describedBy).toContain(message?.[1] ?? 'the message has no id');
		expect(/<div\b[^>]*role="group"[^>]*>/.exec(path)?.[0]).not.toContain('aria-invalid');

		// The message belongs to File path only; with pasted text it would point at nothing.
		const text = render('text');
		expect(text).not.toContain('inside an application root');
		expect(text).not.toContain('aria-invalid="true"');
	}, 30_000);
});
