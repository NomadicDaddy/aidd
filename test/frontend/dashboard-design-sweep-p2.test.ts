import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const frontendRoot = resolve(import.meta.dir, '../../frontend/src');

function source(relativePath: string): Promise<string> {
	return Bun.file(resolve(frontendRoot, relativePath)).text();
}

describe('dashboard design sweep P2', () => {
	test('each full-width readout shares one declared column with the rows it counts', async () => {
		const [summaryRows, statusCard, health] = await Promise.all([
			source('pages/dashboard/FeatureSummaryRows.tsx'),
			source('pages/dashboard/FeatureStatusCard.tsx'),
			source('pages/dashboard/ProjectHealthCard.tsx'),
		]);

		expect(summaryRows).toContain('<div className={`@container ${tableColumnClass}`}>');
		const statusColumn = statusCard.indexOf('<div className={tableColumnClass}>');
		expect(statusColumn).toBeGreaterThan(-1);
		expect(statusColumn).toBeLessThan(statusCard.indexOf('<FilterToolbarReadout'));
		expect(statusColumn).toBeLessThan(statusCard.indexOf('<FeatureStatusRows'));
		const healthColumn = health.indexOf('${tableColumnClass} @min-[88rem]:max-w-none');
		expect(healthColumn).toBeGreaterThan(-1);
		expect(healthColumn).toBeLessThan(health.indexOf('<FilterToolbarReadout'));
		expect(healthColumn).toBeLessThan(health.indexOf('<OverflowScroller'));
	});

	test('the stretched Project Health card lays its rows two across', async () => {
		const health = await source('pages/dashboard/ProjectHealthCard.tsx');

		expect(health).toContain("'@min-[88rem]:grid-cols-2'");
		expect(health).toContain('@min-[88rem]:w-full');
		expect(health).toMatch(/scrollerClassName=\{`grid gap-2 /u);
	});

	test('the previews open on what needs attention, with the headers still sortable', async () => {
		const [summaryRows, statusRows, health] = await Promise.all([
			source('pages/dashboard/FeatureSummaryRows.tsx'),
			source('pages/dashboard/FeatureStatusRows.tsx'),
			source('pages/dashboard/ProjectHealthCard.tsx'),
		]);

		expect(summaryRows).toContain("}>({ direction: 'desc', key: 'pending' });");
		expect(statusRows).toContain("}>({ direction: 'asc', key: 'priority' });");
		for (const rows of [summaryRows, statusRows])
			expect(rows).toContain('<SortableColumnHeader');
		expect(health).toMatch(
			/left\.priorityScore - right\.priorityScore \|\| left\.name\.localeCompare\(right\.name\)/u,
		);
		expect(health.indexOf('.toSorted(')).toBeLessThan(
			health.indexOf('.slice(0, DASHBOARD_CARD_MAX_ROWS)'),
		);
	});
});
