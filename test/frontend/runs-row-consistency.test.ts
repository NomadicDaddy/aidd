import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { sessionStatusLabel } from '../../frontend/src/lib/pipelineSessionStatus.ts';
import { consoleSelectionLabel, runSourceLabel } from '../../frontend/src/lib/runRowUtils.ts';

const EXECUTION_CONTAINERS = [
	'ActiveRunRow.tsx',
	'ActiveRunMobileCard.tsx',
	'PipelineSessionRow.tsx',
];

const FRONTEND_SRC = join(import.meta.dir, '..', '..', 'frontend', 'src');

async function readSource(...segments: string[]): Promise<string> {
	return readFile(join(FRONTEND_SRC, ...segments), 'utf8');
}

async function readRunSource(file: string): Promise<string> {
	return readSource('pages', 'runs', file);
}

function selectionContainerOpeningTag(source: string): string {
	const clickIndex = source.indexOf('onClick={containerSelectionHandler(');
	expect(clickIndex).toBeGreaterThan(-1);
	const startIndex = Math.max(
		source.lastIndexOf('<div', clickIndex),
		source.lastIndexOf('<tr', clickIndex),
	);
	const endIndex = source.indexOf('>', clickIndex);
	expect(startIndex).toBeGreaterThan(-1);
	expect(endIndex).toBeGreaterThan(clickIndex);
	return source.slice(startIndex, endIndex + 1);
}

function renderPipelineRow(): string {
	const session = {
		activeTopLevelStep: null,
		completedAt: 1_000,
		completedTopLevelSteps: 1,
		durationMs: 1_000,
		errorMessage: null,
		executionIdentities: [],
		heldTask: null,
		id: 'session-1',
		outcome: { kind: 'done', parkedRecords: [], reason: 'Every step finished.' },
		ownStepFailures: 0,
		parametersJson: '{}',
		projectName: 'Project One',
		projectPath: 'd:/applications/project-one',
		recipeId: 'recipe-1',
		recipeName: 'Review Features',
		startedAt: 0,
		status: 'completed',
		totalSteps: 2,
	};
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { MemoryRouter } from 'react-router';",
		"import { PipelineSessionRow } from './src/pages/runs/PipelineSessionRow.tsx';",
		`const session = ${JSON.stringify(session)};`,
		"const row = createElement(PipelineSessionRow, { expanded: false, now: 1000, onSelect: () => {}, onStop: () => {}, onToggle: () => {}, projectRouteId: 'project-route', selected: false, session });",
		"const table = createElement('table', null, createElement('tbody', null, row));",
		'console.log(renderToStaticMarkup(createElement(MemoryRouter, null, table)));',
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) {
		throw new Error(new TextDecoder().decode(result.stderr));
	}
	return new TextDecoder().decode(result.stdout).trim();
}

describe('Runs row consistency', () => {
	test('pipeline Name selects Console while Project and Report keep explicit destinations', () => {
		const html = renderPipelineRow();

		expect(html).toMatch(
			/<button[^>]+aria-label="Show Review Features pipeline in Live Console"[^>]+aria-pressed="false"/,
		);
		expect(html).toContain('href="/projects/project-route"');
		expect(html).toContain('href="/pipeline-sessions/session-1"');
		expect(html.match(/href="\/pipeline-sessions\/session-1"/g)).toHaveLength(1);
		expect(html).toContain('>Pipeline</span>');
		expect(html).toContain('>Done</span>');
	});

	test('the narrow date line keeps the project name a link to its project', async () => {
		// Below 75rem of card the Project column folds onto the date line; it was plain text there,
		// so the app name opened nothing at the width most desktops show (Phillip #54294).
		const html = renderPipelineRow();
		const narrow = /<span class="hidden @max-\[75rem\]\/execution:inline">(.*?)<\/span>/.exec(
			html,
		);
		expect(narrow?.[1]).toMatch(
			/^<a [^>]*href="\/projects\/project-route"[^>]*>Project One<\/a> · Pipeline · $/,
		);
		expect(narrow?.[1]).toMatch(/class="[^"]*\binline\b(?!-)/);
		expect(html.match(/href="\/projects\/project-route"/g)).toHaveLength(2);
		const runRow = await readRunSource('ActiveRunRow.tsx');
		expect(
			runRow.match(/<NarrowRowMeta parts=\{narrowMeta\} project=\{narrowProject\} \/>/g),
		).toHaveLength(2);
		expect(runRow).not.toContain('narrowMeta = [\n\t\trun.projectName');
	});

	test('run rows use the same Name, Project, and Kind contract on desktop and mobile', async () => {
		for (const file of ['ActiveRunRow.tsx', 'ActiveRunMobileCard.tsx']) {
			const source = await readRunSource(file);
			expect(source).toContain('<ConsoleSelectionButton');
			expect(source).toContain('label={consoleSelectionLabel(run)}');
			expect(source).toContain('selected={selected}');
			expect(source).toContain('<ProjectDetailLink');
			expect(source).toContain('<Badge tone="neutral">Run</Badge>');
			const container = selectionContainerOpeningTag(source);
			expect(container).not.toContain('tabIndex={0}');
			expect(container).not.toContain('onKeyDown=');
		}
	});

	test('execution containers select on pointer click without becoming keyboard controls', async () => {
		const utils = await readSource('lib', 'runRowUtils.ts');

		// The guard is what keeps the row a convenience target rather than a rival control:
		// clicks on a nested link or button belong to that control.
		expect(utils).toContain("closest('a,button')");
		expect(utils).toContain('export function containerSelectionHandler');

		for (const file of EXECUTION_CONTAINERS) {
			const source = await readRunSource(file);
			expect(source).toContain('onClick={containerSelectionHandler(');
			expect(source).toContain('containerSelectableClass');
			// Pointer-only: no second tab stop, no synthesised Enter/Space on the container.
			const container = selectionContainerOpeningTag(source);
			expect(container).not.toContain('tabIndex={0}');
			expect(container).not.toContain('onKeyDown=');
		}
	});

	test('console selection label contains the visible button text', () => {
		// WCAG 2.5.3 Label in Name: the button renders the run mode, so the accessible name has
		// to carry that same word for speech input to reach it.
		expect(consoleSelectionLabel({ mode: 'coding', projectName: 'Project One' })).toBe(
			'Show coding for Project One in Live Console',
		);
		expect(consoleSelectionLabel({ mode: null, projectName: 'Project One' })).toBe(
			'Show Run for Project One in Live Console',
		);
		expect(
			consoleSelectionLabel({
				id: 'cycle_1234_abcd',
				mode: 'director',
				projectName: 'Director',
				source: 'director',
				summary: 'Director wrote 4 suggestions',
			}),
		).toBe('Show Director wrote 4 suggestions for Director in Live Console');
	});

	test('execution selection uses a pressed native button with visible keyboard focus', async () => {
		const links = await readRunSource('ExecutionRowLinks.tsx');
		const pipelines = await readRunSource('PipelineSessionRow.tsx');
		const mobileRuns = await readRunSource('ActiveRunMobileCard.tsx');

		expect(links).toContain('<button');
		expect(links).toContain('aria-pressed={selected}');
		expect(links).toContain('focus-visible:ring-2');
		expect(pipelines).toContain('selected={selected}');
		expect(mobileRuns).not.toContain('aria-selected');
		expect(pipelines.match(/aria-selected=/gu)).toHaveLength(1);
		const container = selectionContainerOpeningTag(pipelines);
		expect(container).not.toContain('tabIndex={0}');
		expect(container).not.toContain('onKeyDown=');
	});

	test('Active and History share column widths and selected steps stay visible', async () => {
		const table = await readRunSource('UnifiedExecutionTable.tsx');
		const steps = await readRunSource('PipelineStepSubRows.tsx');

		expect(table).toContain('min-w-[63rem] table-fixed');
		expect(table).not.toContain('<colgroup>');
		// Auto-layout let each feed choose different widths. Content and lifecycle controls must
		// no longer move column boundaries; Name alone absorbs the remaining table width. The widths
		// sit on the header cells so a narrow card can drop Project and Kind whole.
		const columns = table.slice(table.indexOf('<thead'), table.indexOf('</thead>'));
		expect(columns.match(/w-(?:\d+)(?= )/g)).toEqual([
			'w-32',
			'w-36',
			'w-60',
			'w-36',
			'w-22',
			'w-32',
		]);
		expect(columns.match(/wideOnlyColumnClass/g)).toHaveLength(2);
		// A step notice spans the columns each tier shows, so the narrow tier gains no widthless
		// columns beside Name (Morticia #53397).
		const stepRows = await readRunSource('PipelineStepTableRows.tsx');
		expect(stepRows).toContain('wideOnlyColumnClass)} colSpan={7}');
		expect(stepRows).toContain('narrowOnlyCellClass)} colSpan={5}');
		// A Director cycle's project and source are both "Director": its date line names it once
		// rather than reading "Director · Run · Director" (Jimmy #53414 after set). It is keyed on the
		// backend's rule for that name, not on text, so a project called "Web" keeps its source
		// (Morticia #53432).
		const runRow = await readRunSource('ActiveRunRow.tsx');
		expect(runRow).toContain("run.source === 'director' && run.mode === 'director'");
		expect(runRow).toContain('...(directorCycle ? [] : [source])');
		expect(runRow).not.toContain('source === run.projectName');
		expect(columns).not.toContain('showLifecycleControls');
		expect(table).toContain('[&_td:nth-child(2)]:wrap-anywhere');
		expect(table).toContain('[&_td:nth-child(5)>span]:whitespace-normal');
		expect(table).not.toMatch(/w-\[\d+%\]/);
		expect(table).toContain('Kind');
		expect(table).toContain('<div key={entryKey(entry)} role="listitem">');
		for (const file of ['ActiveRunRow.tsx', 'PipelineSessionRow.tsx']) {
			expect(await readRunSource(file)).toContain('<td className="max-w-0 py-3 pr-3 pl-4">');
		}
		expect(await readRunSource('PipelineStepTableRows.tsx')).toContain(
			"const nameCellClass = 'max-w-0 py-2 pr-3 align-top text-xs'",
		);
		// Both surfaces render the same `stepSubRows` helper, so the selected step run stays
		// highlighted in the table and in the mobile list from one declaration.
		expect(table).toMatch(/const stepSubRows = [\s\S]*?selectedRunId=/);
		expect(table.match(/stepSubRows\(entry\)/g)).toHaveLength(1);
		for (const surface of [steps, await readRunSource('PipelineStepTableRows.tsx')]) {
			expect(surface).toContain("aria-current={selected ? 'true' : undefined}");
			expect(surface).toContain('aria-pressed={selected}');
		}
		// A sub-row grid that mirrors the colgroup by hand is one rebalance away from leaving every
		// expanded step offset from the columns it is supposed to sit under. The desktop steps are
		// `<td>` in this table, so they take these widths by construction.
		expect(steps).not.toContain('grid-cols-[');
	});

	test('run origin labels use the current Director name from one shared helper', async () => {
		// "Coordinator" was renamed to Director; three surfaces carried drifted copies of this
		// mapping ('Coordinator' here, abbreviated 'Coord' on the dashboard and project tab), so
		// the rename missed two of them. One helper, and a check that nobody re-inlines it.
		expect(runSourceLabel({ source: 'director' })).toBe('Director');
		expect(runSourceLabel({ source: 'cli' })).toBe('CLI');
		expect(runSourceLabel({ source: 'web' })).toBe('Web');
		// A scheduled run read "Web" (Alice, mail 45d4b84c): it names itself, as on Telemetry.
		expect(runSourceLabel({ source: 'scheduled' })).toBe('Scheduled');

		const surfaces = await Promise.all([
			readRunSource('ActiveRunRow.tsx'),
			readRunSource('ActiveRunMobileCard.tsx'),
			readFile(join(FRONTEND_SRC, 'pages', 'dashboard', 'ActiveRunsCard.tsx'), 'utf8'),
			// The Runs tab's table and card stack were extracted into this panel when the pair
			// was added; the tab itself now only composes panels.
			readFile(
				join(FRONTEND_SRC, 'pages', 'projects', 'detail', 'ActiveRunsPanel.tsx'),
				'utf8',
			),
		]);
		for (const source of surfaces) {
			expect(source).toContain('runSourceLabel(run)');
			expect(source).not.toMatch(/Coordinator|'Coord'/);
		}

		// The detail a row opens is the fifth surface, and the one where a drifted label would be
		// hardest to spot: the row and the panel it opens would disagree about the same run. It
		// names its prop differently, so it is checked here rather than in the loop above.
		const detail = await readRunSource('RunDetailPanel.tsx');
		expect(detail).toContain('runSourceLabel(selectedRun)');
		expect(detail).not.toMatch(/Coordinator|'Coord'/);
	});

	test('pipeline status labels match run-row title casing', () => {
		expect(sessionStatusLabel('running')).toBe('Running');
		expect(sessionStatusLabel('completed')).toBe('Completed');
		expect(sessionStatusLabel('completed_with_failures')).toBe('Completed with failures');
	});
});
