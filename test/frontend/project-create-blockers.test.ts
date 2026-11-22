import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
	baseCreateBlockers,
	createBlockers,
	type CreateLaneState,
} from '../../frontend/src/pages/projects/projectNewPanelUtils.ts';

// remediation-20261122-create-lane-says-why-the-spec-path-is-refused: Create was disabled with
// nothing said (Phillip #62586), for the spec path and for every other reason (Morticia's L-1).

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

const ready: CreateLaneState = {
	applicationRoots: ['d:\\applications'],
	descriptionMissing: false,
	githubIncomplete: false,
	lane: 'fresh',
	name: 'lockstep',
	root: 'd:\\applications',
	specKind: 'none',
	specPath: '',
	specText: '',
	templateMissing: false,
};

describe('what Create still needs', () => {
	test('nothing when the lane is ready', () => {
		expect(createBlockers(ready)).toEqual([]);
		expect(
			createBlockers({
				...ready,
				specKind: 'path',
				specPath: 'd:\\applications\\x\\spec.md',
			}),
		).toEqual([]);
		expect(createBlockers({ ...ready, specKind: 'text', specText: 'An app.' })).toEqual([]);
	});

	test('names each reason the button is disabled', () => {
		expect(createBlockers({ ...ready, name: '' })).toEqual(['a name']);
		expect(createBlockers({ ...ready, name: 'has space' })).toEqual(['a valid name']);
		expect(createBlockers({ ...ready, root: '' })).toEqual([
			'an application root (set one in Settings)',
		]);
		expect(createBlockers({ ...ready, specKind: 'text', specText: '  ' })).toEqual([
			'the spec text',
		]);
		expect(createBlockers({ ...ready, specKind: 'path' })).toEqual(['the spec file path']);
		expect(
			createBlockers({ ...ready, specKind: 'path', specPath: 'F:\\elsewhere\\spec.md' }),
		).toEqual(['a spec file inside an application root']);
		expect(createBlockers({ ...ready, descriptionMissing: true })).toEqual([
			'a description (the template requires one)',
		]);
	});

	test('a missing template or GitHub repository counts only in its own lane', () => {
		expect(createBlockers({ ...ready, lane: 'template', templateMissing: true })).toEqual([
			'a template',
		]);
		expect(createBlockers({ ...ready, templateMissing: true })).toEqual([]);
		expect(createBlockers({ ...ready, githubIncomplete: true, lane: 'github' })).toEqual([
			'a GitHub repository',
		]);
		expect(createBlockers({ ...ready, githubIncomplete: true })).toEqual([]);
	});

	test('lists every reason at once, and Choose for me shares only the name, root and spec ones', () => {
		const state = {
			...ready,
			descriptionMissing: true,
			lane: 'template' as const,
			name: '',
			templateMissing: true,
		};
		expect(createBlockers(state)).toEqual([
			'a name',
			'a template',
			'a description (the template requires one)',
		]);
		expect(baseCreateBlockers(state)).toEqual(['a name']);
	});
});

describe('the create footer', () => {
	const render = (createMissing: string[], createPending = false): string => {
		const props = {
			advisorDisabled: true,
			advisorNeedsSpec: true,
			advisorPending: false,
			createDisabled: createMissing.length > 0,
			createLabel: 'Create Fresh',
			createMissing,
			createPending,
			launchTarget: {},
			showAdvisor: true,
		};
		const script = [
			"import { createElement } from 'react';",
			"import { renderToStaticMarkup } from 'react-dom/server';",
			"import { ProjectCreateActions } from './src/pages/projects/ProjectCreateActions.tsx';",
			`const props = ${JSON.stringify(props)};`,
			'for (const key of ["onAskAdvisor", "onClose", "onLaunchTargetChange", "onSubmit"]) props[key] = () => {};',
			// LaunchTargetControl reads the query client, as it does inside the panel.
			"import { QueryClient, QueryClientProvider } from '@tanstack/react-query';",
			'const client = new QueryClient();',
			'const footer = createElement(ProjectCreateActions, props);',
			'console.log(renderToStaticMarkup(createElement(QueryClientProvider, { client }, footer)));',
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

	test('a disabled Create says what it needs, and the button is described by it', () => {
		const html = render(['a name', 'a spec file inside an application root']);
		const line = /<p\b[^>]*\bid="([^"]+)"[^>]*>([^<]*)<\/p>/.exec(html);
		expect(line?.[2]).toBe('Create needs a name, a spec file inside an application root.');
		const button = [...html.matchAll(/<button\b[^>]*>/g)]
			.map((m) => m[0])
			.find((b) => /disabled/.test(b) && /aria-describedby/.test(b));
		expect(button).toContain(`aria-describedby="${line?.[1] ?? 'no id'}"`);
	}, 30_000);

	test('says nothing when Create is ready or already creating', () => {
		expect(render([])).not.toContain('Create needs');
		expect(render(['a name'], true)).not.toContain('Create needs');
	}, 30_000);
});
