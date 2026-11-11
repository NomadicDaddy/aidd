import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');
const TELEMETRY_DIR = join(FRONTEND_ROOT, 'src', 'pages', 'telemetry');

/**
 * Renders the telemetry surfaces this feature reshaped through react-dom/server and returns each
 * markup string. Structure claims — a suppressed bar, a title-cased badge, a column that drops
 * below `md` — are only worth asserting against what the components actually emit.
 */
interface Rendered {
	disclosure: string;
	leaderboardRanked: string;
	leaderboardTied: string;
	summary: string;
	table: string;
	tableRunless: string;
}

function renderSurfaces(): Rendered {
	const script = String.raw`
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { LeaderboardCard } from './src/pages/telemetry/LeaderboardCard.tsx';
import { InvocationsTable } from './src/pages/telemetry/InvocationsTable.tsx';
import { TelemetryDisclosure } from './src/pages/telemetry/TelemetryDisclosure.tsx';
import { TelemetrySummary } from './src/pages/telemetry/TelemetrySummary.tsx';

function row(resourceId, total) {
	return {
		avgDurationMs: 1000,
		completed: total,
		failed: 0,
		flagged: 0,
		killed: 0,
		lastUsedAt: 1700000000000,
		nested: 0,
		noWork: 0,
		resourceId,
		resourceName: resourceId,
		resourceType: 'skill',
		running: 0,
		stopped: 0,
		topLevel: total,
		total,
		warnings: 0,
	};
}

function invocation(overrides) {
	return {
		argsPresent: false,
		backend: null,
		completedAt: null,
		durationMs: 1000,
		errorMessage: null,
		exitCode: null,
		id: 'inv_1',
		model: null,
		parentInvocationId: null,
		parentResourceId: null,
		parentResourceName: null,
		parentResourceType: null,
		projectName: 'demo',
		projectPath: 'd:/applications/demo',
		resourceId: 'demo-skill',
		resourceName: 'Demo skill',
		resourceType: 'skill',
		runExitCode: null,
		runId: null,
		runStatus: null,
		runStopReason: null,
		runSummary: null,
		sessionId: null,
		source: 'web',
		startedAt: 1700000000000,
		status: 'failed',
		...overrides,
	};
}

const totals = { completed: 1, failed: 1, flagged: 0, killed: 0, nested: 4, noWork: 0, running: 1, stopped: 0, topLevel: 8, total: 12, warnings: 6 };

function render(element) {
	return renderToStaticMarkup(createElement(MemoryRouter, null, element));
}

console.log(JSON.stringify({
	disclosure: render(createElement(TelemetryDisclosure)),
	leaderboardRanked: render(createElement(LeaderboardCard, { rows: [row('a', 9), row('b', 2)] })),
	leaderboardTied: render(createElement(LeaderboardCard, { rows: [row('a', 1), row('b', 1)] })),
	summary: render(createElement(TelemetrySummary, { totals, windowLabel: '7d' })),
	tableRunless: render(createElement(InvocationsTable, { invocations: [invocation({ id: 'plain' })] })),
	table: render(createElement(InvocationsTable, {
		invocations: [
			invocation({ id: 'echo', runExitCode: 0, runStatus: 'completed', status: 'completed' }),
			invocation({ id: 'dirty', runExitCode: 0, runStatus: 'completed', runSummary: 'uncommitted_source_files: src/a.ts', status: 'completed' }),
			invocation({ id: 'gate', runExitCode: 1, runStatus: 'failed', runStopReason: 'blocked', status: 'failed' }),
		],
	})),
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as Rendered;
}

const rendered = renderSurfaces();

async function telemetrySource(file: string): Promise<string> {
	return readFile(join(TELEMETRY_DIR, file), 'utf8');
}

/**
 * The wide table and the card stack that replaces it below `xl`, as two markup strings.
 *
 * `InvocationsTable` renders both, so an assertion over the whole string counts each shared piece
 * twice and cannot tell which half it came from. Splitting at the stack's own gate is what lets a
 * claim be made about each rendering separately — which is the point, since the two are supposed
 * to carry the same information in different shapes.
 */
function splitAtStack(markup: string): [string, string] {
	const boundary = markup.indexOf('xl:hidden');
	expect(boundary).toBeGreaterThan(-1);
	return [markup.slice(0, boundary), markup.slice(boundary)];
}

describe('telemetry surfaces stay on the token and type scales', () => {
	test('no telemetry file paints from the raw palette or invents a type step', async () => {
		const files = [
			'ChartAxes.tsx',
			'InvocationDetails.tsx',
			'InvocationsTable.tsx',
			'LeaderboardCard.tsx',
			'OutputTimeseriesChart.tsx',
			'TelemetryChartTable.tsx',
			'TelemetryComponents.tsx',
			'TelemetryDisclosure.tsx',
			'TelemetryPage.tsx',
			'TelemetrySummary.tsx',
		];
		const sources = await Promise.all(files.map(telemetrySource));

		for (const [index, source] of sources.entries()) {
			// `text-neutral-500` on the card surface measures ~3.9:1; `--muted-foreground` clears
			// 4.5:1. Every caption on this page was on the failing value.
			expect(
				`${files[index]}: ${/(?:^|[^-\w])(?:bg|text|border)-(?:neutral|slate|teal|zinc|gray)-\d/.test(source)}`,
			).toBe(`${files[index]}: false`);
			// `text-[0.65rem]` and `text-[0.7rem]` are the same step as the declared `text-2xs`,
			// spelled three different ways.
			expect(`${files[index]}: ${/text-\[0\.\d+rem\]/.test(source)}`).toBe(
				`${files[index]}: false`,
			);
		}
	});

	test('the field-label micro step is declared once and consumed, not re-typed', async () => {
		const [typography, details] = await Promise.all([
			readFile(join(FRONTEND_ROOT, 'src', 'lib', 'typography.ts'), 'utf8'),
			telemetrySource('InvocationDetails.tsx'),
		]);

		expect(typography).toContain(
			"export const microLabelClass = 'text-2xs font-medium tracking-wide uppercase'",
		);
		expect(details).toContain("import { microLabelClass } from '../../lib/typography.ts'");
		expect(details).toContain('${microLabelClass}');
	});

	test('the segmented control track re-themes with the cards it sits in', async () => {
		const control = await readFile(
			join(FRONTEND_ROOT, 'src', 'components', 'ui', 'segmented-control.tsx'),
			'utf8',
		);

		expect(control).toContain('rounded-md border border-border bg-muted p-1');
		expect(control).not.toContain('bg-white');
		expect(control).not.toMatch(/neutral-\d/);
	});
});

describe('telemetry lets the data lead', () => {
	test('the privacy card folds its four columns behind a summary that still states the promise', () => {
		expect(rendered.disclosure).toContain('<details');
		expect(rendered.disclosure).toContain('What aidd records');
		// The promise itself is the point of the card, so it stays outside the fold.
		const summaryEnd = rendered.disclosure.indexOf('</summary>');
		expect(summaryEnd).toBeGreaterThan(0);
		expect(rendered.disclosure.slice(0, summaryEnd)).toContain(
			'All telemetry stays in this local aidd installation',
		);
		// The four dense categories are inside the fold.
		expect(rendered.disclosure.slice(summaryEnd)).toContain('AI call diagnostics');
		// The destination link is not part of the statement and is never folded away.
		expect(rendered.disclosure.slice(summaryEnd)).toContain('View system and browser metrics');
	});

	test('the summary tiles anchor their values to a common baseline and pack as the column widens', async () => {
		const summary = await telemetrySource('TelemetrySummary.tsx');

		// The baseline is `Metric`'s, not a `CountCard` class declared here, so this page does not
		// state it — but the property still has to survive, which is why the assertion reads the
		// rendered markup rather than a class name on this page.
		expect(summary).toContain(
			'@min-[20rem]:grid-cols-2 @min-[45rem]:grid-cols-4 @min-[61rem]:grid-cols-8',
		);
		expect(summary).not.toMatch(/flex h-full flex-col/);
		expect(rendered.summary).toContain('flex h-full flex-col');
		// The reading column stacks from the top of a full-height tile rather than distributing
		// down it. `justify-between` standing in for the baseline gets it wrong whenever a
		// tile carries a footer: the footer takes its height out of the row the value is being
		// pushed to the bottom of, leaving Priority Health's value 51px above its neighbours'.
		expect(rendered.summary).toContain('flex min-w-0 flex-1 flex-col');
		expect(rendered.summary).not.toContain('flex-col justify-between');
	});

	test('the two chart columns size to their own content, on the page’s own width', async () => {
		const page = await telemetrySource('TelemetryPage.tsx');

		// The split reads the page's width rather than the window's: `xl:` measured a viewport the
		// sidebar had already taken 240px out of, so the two columns appeared 240px before the page
		// had room for them.
		expect(page).toContain(
			'grid items-start gap-4 @min-[88.375rem]:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]',
		);
		expect(page).not.toContain('xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]');
		// The step also has to clear what the split asks its own contents to do. Most used and Cost
		// by project columnise from 45rem of card content; the 1.1fr track first delivers that above
		// 86.68rem of section width (1.1/2 × (W − 16) − 34px of card chrome ≥ 720px). The ladder's
		// existing 88.375rem step is the one above that minimum. At the earlier 61rem step both
		// nested grids stayed single-column at 1440, and the left stack left a nearly full blank
		// viewport beside it (design-sweep LOC-5). Below the step the section stays one full-width
		// column rather than a split whose halves cannot fill.
		expect(page).not.toContain('@min-[61rem]:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]');
	});

	test('the leaderboard columnises rather than leaving a void beside its lower half', async () => {
		const leaderboard = await telemetrySource('LeaderboardCard.tsx');
		const page = await telemetrySource('TelemetryPage.tsx');

		// Ten single-file rows stood 1180px tall against a 692px stack of three charts, which left
		// an 876x488 empty region at 2250 — the largest on any surface in the app. The bounded
		// single track prevents one machine label from widening every row; once the card is wide
		// enough, the rows still split into the two columns that close the void.
		expect(leaderboard).toContain(
			'grid grid-cols-[minmax(0,1fr)] gap-2 @min-[45rem]:grid-cols-2',
		);
		expect(leaderboard).not.toContain('<ol className="space-y-2">');
		// And the card the rows sit in is what declares the container they measure.
		expect(page).toContain('<Card className="@container flex flex-col gap-3">');
	});

	test('the filter-driven output message is the shared empty surface with a way out', async () => {
		const page = await telemetrySource('TelemetryPage.tsx');

		expect(page).toContain('<EmptyState');
		expect(page).toContain("onClick={() => setTypeFilter('all')}");
		expect(page).not.toContain('border-dashed border-border p-4 text-xs');
	});

	test('the diverging chart stops reserving half its height for an arm that never fills it', async () => {
		const output = await telemetrySource('OutputTimeseriesChart.tsx');

		expect(output).toContain('flex h-32 gap-1');
		expect(output).not.toContain('flex h-40 gap-1');
	});
});

describe('leaderboard rows', () => {
	test('nest by fill rather than by a second border of the card’s own weight', () => {
		expect(rendered.leaderboardRanked).toContain('bg-muted/90 shadow-inner');
		expect(rendered.leaderboardRanked).not.toContain('rounded-md border border-border p-3');
	});

	test('draw a bar only when the rows actually rank', () => {
		// Two rows at 9 and 2: the bar carries the comparison.
		expect(rendered.leaderboardRanked).toContain('rounded-full bg-accent');
		// Two rows both at 1: ten identical full-width bars said nothing the counts did not.
		expect(rendered.leaderboardTied).not.toContain('rounded-full bg-accent');
		expect(rendered.leaderboardTied).toContain('>1<');
	});
});

describe('recent invocations table', () => {
	test('reports one casing for a status regardless of whether a run backs the row', () => {
		// Scoped to the Status badge: the Inspect panel legitimately prints the raw lowercase value
		// under "Raw invocation status", and that is the one place it belongs.
		const badgeText = /ring-inset[^"]*"[^>]*>([^<]+)</;

		expect(rendered.tableRunless.match(badgeText)?.[1]).toBe('Failed');
	});

	test('keeps the secondary status line only where it adds information', () => {
		// Both renderings are in this markup now, and the status cell is shared between them, so
		// the assertion runs per half — a stack that dropped the line would still pass a count
		// taken over the whole string.
		const halves = splitAtStack(rendered.table);
		const secondaryLines = (markup: string) =>
			[
				...markup.matchAll(
					/class="mt-0[.]5 block text-2xs text-muted-foreground">([^<]+)</g,
				),
			].map((match) => match[1]);

		// The line names the summary tile the row is counted under, not the raw invocation status:
		// the two disagree, and the raw one named a tile that does not count the row. A clean
		// "Completed" is counted under Completed and says nothing worth a second line; a dirty tree
		// and a blocked gate are each tallied somewhere their badge does not name.
		expect(rendered.table).toContain('>Completed<');
		expect(rendered.table).toContain('Completed · dirty tree');
		expect(rendered.table).toContain('Blocked: gate');
		for (const half of halves) {
			expect(secondaryLines(half)).toEqual([
				'Counted under Warnings',
				'Counted under Failed',
			]);
		}
		expect(rendered.tableRunless).not.toMatch(
			/class="mt-0[.]5 block text-2xs text-muted-foreground"/,
		);
	});

	test('keeps below xl the two columns a table would drop', () => {
		// No `hidden xl:table-cell` on the eight cells: hiding Source and Project on a phone because
		// seven columns do not fit is the card stack standing in for itself — a column removed
		// rather than relocated, so the information is simply gone below the breakpoint. With a
		// real stack the hiding is not a trade-off worth making, and no constant expresses it.
		const [table, stack] = splitAtStack(rendered.table);

		expect(rendered.table).not.toContain('table-cell');
		for (const half of [table, stack]) {
			expect(half).toContain('>Web<');
			expect(half).toContain('>demo<');
		}
		expect(rendered.table).toContain('whitespace-nowrap');
	});

	test('sits in the scrollport that signals and exposes its overflow', async () => {
		const table = await telemetrySource('InvocationsTable.tsx');

		expect(table).toContain('<OverflowScroller');
		expect(table).not.toContain('<div className="overflow-x-auto">');
		expect(rendered.table).toContain('data-overflow-scroller');
		const headers = [...rendered.table.matchAll(/<th class="([^"]+)" scope="col">/g)];
		expect(headers[0]?.[1]).not.toMatch(/\bw-\d/);
		// Project is a fixed track sized to its longest likely name; Resource alone takes the
		// remainder (Jimmy #41027).
		expect(headers[2]?.[1]).toMatch(/\bw-52\b/);
	});

	test('the Inspect panel is a lazy-mounted sunken card, not a hand-rolled well', async () => {
		const details = await telemetrySource('InvocationDetails.tsx');

		expect(details).toContain('<Card className="@container w-full p-3" variant="sunken">');
		expect(details).toContain(
			"export const inspectTriggerClass = 'text-xs font-medium text-accent hover:underline'",
		);
		expect(details).toContain('{open ? (');
		expect(rendered.table).not.toContain('bg-muted/90 shadow-inner');
	});

	test('the panel takes a full-width row instead of widening the last column', async () => {
		const details = await telemetrySource('InvocationDetails.tsx');
		const table = await telemetrySource('InvocationsTable.tsx');

		// A 672px panel inside a column sized for the word 'Inspect' widened the table to 1518px
		// inside a 1236px scroller, so opening one row scrolled every other row's Resource column
		// off the left edge. The panel is sized by its container now and the table gives it a row.
		expect(details).not.toContain('w-[min(42rem,75vw)]');
		expect(table).toContain('colSpan={columns.length}');
		expect(table).toContain('aria-expanded={open}');
		expect(table).toContain('aria-controls={panelId}');
	});

	test('both disclosure triggers on the page wear the app’s chevron', async () => {
		const [details, disclosure, marker, table] = await Promise.all([
			telemetrySource('InvocationDetails.tsx'),
			telemetrySource('TelemetryDisclosure.tsx'),
			readFile(
				join(FRONTEND_ROOT, 'src', 'components', 'shared', 'DisclosureMarker.tsx'),
				'utf8',
			),
			telemetrySource('InvocationsTable.tsx'),
		]);

		// One page was offering two unrelated affordances for one gesture: the privacy card drew a
		// literal '›' and the Inspect rows kept the browser's native triangle, tinted teal by the
		// inherited `text-accent`.
		expect(marker).toContain("from 'lucide-react/dist/esm/icons/chevron-right'");
		expect(details).toContain('marker:content-none');
		expect(details).toContain('<DisclosureMarker />');
		expect(disclosure).toContain('<DisclosureMarker />');
		expect(table).toContain('<DisclosureMarker open={open} />');
		expect(marker).toContain('group-open:rotate-90');
		// Asserted on the markup, not the module: the comment above the replacement names the
		// glyph it replaced, and a source scan cannot tell that apart from still drawing it.
		expect(rendered.disclosure).not.toContain('›');
	});
});
