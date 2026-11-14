import { describe, expect, test } from 'bun:test';

import {
	buildDashboardSummary,
	DASHBOARD_PREVIEW_ROWS,
} from '../../backend/src/services/project/dashboardSummary.ts';
import {
	makeDashboardFleet,
	makeDashboardPortStatus,
} from '../_helpers/dashboard-fleet-fixture.ts';

const fleet = makeDashboardFleet();
const summary = buildDashboardSummary(fleet, makeDashboardPortStatus(fleet));

function rank(priority: null | number | string): number {
	return typeof priority === 'number' ? priority : Number.MAX_SAFE_INTEGER;
}

describe('dashboard Feature Status preview order (design sweep P2)', () => {
	test('each bucket previews the most urgent rows: priority, then project, then feature', () => {
		for (const bucket of summary.featureStatus.buckets) {
			for (let index = 1; index < bucket.rows.length; index += 1) {
				const left = bucket.rows[index - 1];
				const right = bucket.rows[index];
				if (left === undefined || right === undefined) throw new Error('missing row');
				const byPriority = rank(left.priority) - rank(right.priority);
				const byProject = left.projectName.localeCompare(right.projectName);
				expect(
					byPriority < 0 ||
						(byPriority === 0 && byProject < 0) ||
						(byPriority === 0 &&
							byProject === 0 &&
							left.directory.localeCompare(right.directory) <= 0),
				).toBe(true);
			}
		}
	});

	test('the preview is the head of the whole bucket in that order, not of one project', () => {
		const pendingFeatures = fleet
			.flatMap((project) => project.featureStatus)
			.filter((feature) => feature.type === 'feature' && !feature.completed);
		const best = Math.min(...pendingFeatures.map((feature) => rank(feature.priority)));
		const bucket = summary.featureStatus.buckets.find(
			(entry) => entry.state === 'pending' && entry.type === 'feature',
		);
		expect(bucket?.rows).toHaveLength(Math.min(DASHBOARD_PREVIEW_ROWS, pendingFeatures.length));
		expect(bucket?.rows.every((row) => rank(row.priority) === best)).toBe(true);
	});
});
