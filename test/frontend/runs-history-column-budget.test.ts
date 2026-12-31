import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { PipelineSessionRecord } from '../../frontend/src/api/types.ts';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

const session: PipelineSessionRecord = {
	activeTopLevelStep: null,
	completedAt: 2_000,
	completedTopLevelSteps: 1,
	durationMs: 1_000,
	errorMessage: null,
	executionIdentities: [],
	heldTask: null,
	id: 'session-1',
	outcome: null,
	parametersJson: '{}',
	ownStepFailures: 0,
	parkedWorkRuns: 0,
	projectName: 'aidd',
	projectPath: 'D:/applications/aidd',
	recipeId: 'skill:feature-review',
	recipeName: 'Feature Review',
	recipeSha256: null,
	skippedTopLevelSteps: 0,
	startedAt: 1_000,
	status: 'completed',
	stopRequestedAt: null,
	totalSteps: 1,
};

function renderTable(showLifecycleControls: boolean): string {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { MemoryRouter } from 'react-router';",
		"import { UnifiedExecutionTable } from './src/pages/runs/UnifiedExecutionTable.tsx';",
		`const session = ${JSON.stringify(session)};`,
		`const table = createElement(UnifiedExecutionTable, {
			continuedRunIds: new Set(), continuePendingId: undefined,
			description: 'Finished runs.', emptyMessage: 'No runs.',
			entries: [{ kind: 'pipeline', session }],
			expandedSessions: new Set(), icon: createElement('span'),
			onContinue: () => {}, onKill: () => {}, onSelectPipeline: () => {},
			onSelectRun: () => {}, onSelectStepRun: () => {}, onStop: () => {},
			onStopSession: () => {}, onToggleSession: () => {}, projectRouteIdByPath: new Map(),
			selection: undefined,
			showLifecycleControls: ${showLifecycleControls}, title: 'History'
		});`,
		'console.log(renderToStaticMarkup(createElement(MemoryRouter, null, table)));',
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

// The width token of each header cell, '' for Name, which takes the remainder.
function columnClasses(html: string): string[] {
	return Array.from(
		html.matchAll(/<th class="([^"]+)"/g),
		(match) => (match[1] ?? '').split(' ').find((token) => /^w-\d/.test(token)) ?? '',
	);
}

function wideOnlyHeaders(html: string): string[] {
	return Array.from(html.matchAll(/<th class="([^"]+)"[^>]*>([^<]+)</g), (match) =>
		(match[1] ?? '').includes('@max-[75rem]/execution:hidden') ? (match[2] ?? '').trim() : '',
	).filter(Boolean);
}

describe('Runs History column budget', () => {
	test('renders shared column widths through the real execution table', () => {
		const html = renderTable(false);

		expect(columnClasses(html)).toEqual(['', 'w-32', 'w-36', 'w-60', 'w-36', 'w-22', 'w-32']);
		// Below 75rem of card, Project and Kind fold onto the name cell's date line.
		expect(wideOnlyHeaders(html)).toEqual(['Project', 'Kind']);
		expect(html).toContain('@container/execution');
		expect(html).toContain('table-fixed');
		expect(html).toContain('max-w-[80rem]');
		expect(html).toContain('Feature Review');
		expect(html).toContain('href="/pipeline-sessions/session-1"');
	});

	test('keeps every track aligned when History omits lifecycle controls', () => {
		const active = renderTable(true);
		const history = renderTable(false);
		expect(columnClasses(active)).toEqual(columnClasses(history));
		expect(columnClasses(active).at(-1)).toBe('w-32');
		expect(active).toContain('Stop unavailable: session completed');
		expect(history).not.toContain('Stop unavailable: session completed');
	});
});
