import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

// A cycle whose agent read only part of the fleet summary must say so wherever its suggestions are
// shown (Recent Cycles and above the suggestion list), in the neutral note style.

function renderList(input: { coverage: string; status: string }): string {
	const suggestion = {
		confidence: null,
		createdAt: 0,
		cycleId: 'cycle_1',
		description: 'd',
		evidence: null,
		id: 's1',
		launchedPipelineSessionId: null,
		launchedRunId: null,
		projectId: 'aidd',
		rank: 1,
		reasoning: 'r',
		resolvedAt: null,
		riskLevel: 'HIGH',
		status: input.status,
		suggestedArgs: null,
		suggestedRecipe: null,
		taskType: 'audit_remediation',
		title: 'A suggestion',
	};
	const cycle = { id: 'cycle_1', inputCoverage: input.coverage, status: 'completed' };
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { MemoryRouter } from 'react-router';",
		"import { DirectorSuggestionsList } from './src/pages/director/DirectorSuggestions.tsx';",
		`const suggestions = ${JSON.stringify([suggestion])};`,
		`const cycles = ${JSON.stringify([cycle])};`,
		'const noop = () => undefined;',
		'const list = createElement(DirectorSuggestionsList, { cycles, onDismiss: noop, onLaunch: noop, suggestions });',
		'console.log(JSON.stringify(renderToStaticMarkup(createElement(MemoryRouter, null, list))));',
	];
	const result = Bun.spawnSync([process.execPath, '-e', script.join('\n')], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as string;
}

describe('Partial input note above the suggestion list', () => {
	test('shows for a pending suggestion from a partial cycle, in the neutral style', () => {
		const html = renderList({ coverage: 'pages_partial', status: 'pending' });
		const note = /<div class="([^"]*)"><svg[^>]*>.*?<\/svg><span[^>]*>Partial input/.exec(html);
		expect(note).not.toBeNull();
		const classes = note?.[1] ?? '';
		expect(classes).toContain('border-border');
		expect(classes).toContain('bg-muted');
		expect(classes).toContain('text-muted-foreground');
		expect(classes).not.toMatch(/red|amber/);
	});

	test('is absent for a complete or inline cycle', () => {
		expect(renderList({ coverage: 'pages_complete', status: 'pending' })).not.toContain(
			'Partial input',
		);
		expect(renderList({ coverage: 'inline', status: 'pending' })).not.toContain(
			'Partial input',
		);
	});

	test('is absent when the partial cycle only left launched suggestions', () => {
		expect(renderList({ coverage: 'pages_partial', status: 'launched' })).not.toContain(
			'Partial input',
		);
	});
});
