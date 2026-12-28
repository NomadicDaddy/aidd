import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { ProjectMilestonesView } from '../../frontend/src/api/types.ts';

const FRONTEND = resolve(import.meta.dir, '../../frontend');

function view(
	violations: { featureDirectory: string; featurePasses: boolean }[],
	unmappedFeatureDirectories: string[] = [],
	aheadOfVersion: ProjectMilestonesView['aheadOfVersion'] = [],
): ProjectMilestonesView {
	return {
		activeMilestone: 'v3.0',
		aheadOfVersion,
		gateBlocked: unmappedFeatureDirectories.length > 0,
		lifecycle: 'active',
		milestones: [
			{
				completed: 1,
				deferred: 0,
				description: null,
				featureDirectories: ['a'],
				name: 'v2.0',
				priority: 1,
				total: 1,
			},
			{
				completed: 0,
				deferred: 0,
				description: null,
				featureDirectories: ['b'],
				name: 'v3.0',
				priority: 2,
				total: 1,
			},
		],
		unmappedFeatureDirectories,
		violations: violations.map((entry) => ({
			dependency: 'later-work',
			dependencyMilestone: 'v3.0',
			featureDirectory: entry.featureDirectory,
			featurePasses: entry.featurePasses,
			milestone: 'v2.0',
		})),
	};
}

function renderCallout(views: ProjectMilestonesView[]): string[] {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { MilestonesGateCallout } from './src/pages/projects/detail/MilestonesGateCallout.tsx';",
		`const views = ${JSON.stringify(views)};`,
		'console.log(JSON.stringify(views.map((view) => ' +
			'renderToStaticMarkup(createElement(MilestonesGateCallout, { view })))));',
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as string[];
}

describe('milestones gate callout severity', () => {
	test('does not call a violation on a completed feature blocking', () => {
		// The reported defect: two completed v2.0 features depending on v3.0 work rendered
		// "2 blocking" while the live gate reported `gateBlocked: false`. Nothing was blocked and
		// no work was stranded -- the ordering was only wrong on paper.
		const [markup = ''] = renderCallout([
			view([
				{ featureDirectory: 'coordinator-auto-cycle-scheduling', featurePasses: true },
				{ featureDirectory: 'devdiary-boundary-day-amendment', featurePasses: true },
			]),
		]);

		expect(markup).not.toContain('blocking');
		expect(markup).toContain('2 out of order');
		expect(markup).toContain('already completed');
		// Amber, not red: attention without claiming the gate is shut.
		expect(markup).toContain('text-amber-800');
		expect(markup).not.toContain('text-red-700');
	});

	test('keeps a violation on an unfinished feature red and names it unreachable', () => {
		const [markup = ''] = renderCallout([
			view([{ featureDirectory: 'still-open', featurePasses: false }]),
		]);

		expect(markup).toContain('1 unreachable');
		expect(markup).toContain('cannot be selected at all');
		expect(markup).toContain('text-red-700');
	});

	test('counts the two kinds separately rather than summing them', () => {
		// Summing is what produced the misleading label: an unmapped directory shuts the gate
		// project-wide, a violation never does, so one number cannot describe both.
		const [markup = ''] = renderCallout([
			view(
				[
					{ featureDirectory: 'shipped', featurePasses: true },
					{ featureDirectory: 'open', featurePasses: false },
				],
				['orphan'],
			),
		]);

		expect(markup).toContain('1 blocking');
		expect(markup).toContain('1 unreachable');
		expect(markup).toContain('1 out of order');
		expect(markup).not.toContain('3 blocking');
	});

	test('lists completed records placed ahead of the app in amber, with the fix each needs', () => {
		// summon at 1.1.1 kept completed records in v1.2 (#55973): one unstamped, one stamped earlier.
		const [markup = ''] = renderCallout([
			view(
				[],
				[],
				[
					{
						appVersion: '1.1.1',
						expectedMilestone: null,
						featureDirectory: 'room-history-page',
						milestone: 'v1.2',
						shippedVersion: null,
					},
					{
						appVersion: '1.1.1',
						expectedMilestone: 'v1.0',
						featureDirectory: 'windows-bundled-installer',
						milestone: 'v1.1',
						shippedVersion: '1.0.0',
					},
				],
			),
		]);

		expect(markup).toContain('2 placed ahead');
		expect(markup).toContain('the app is at 1.1.1');
		expect(markup).toContain('Each line says where it belongs');
		expect(markup).toContain('room-history-page');
		expect(markup).toContain(
			'above the app&#x27;s 1.1.1, with no shippedVersion. Stamp where it shipped and move it there, or say in shipsNothing why nothing shipped',
		);
		expect(markup).toContain('shipped in 1.0.0, so it belongs in v1.0');
		// Each line carries its own fix, so the summary never tells a stamped record to stamp itself.
		expect(markup).not.toContain('stamp its shippedVersion');
		expect(markup).toContain('text-amber-800');
		expect(markup).not.toContain('text-red-700');
		expect(markup).not.toContain('blocking');
	});

	test('names the app version only when an unstamped record is listed (Jimmy #56034)', () => {
		const [markup = ''] = renderCallout([
			view(
				[{ featureDirectory: 'shipped', featurePasses: true }],
				[],
				[
					{
						appVersion: '1.1.1',
						expectedMilestone: 'v1.0',
						featureDirectory: 'windows-bundled-installer',
						milestone: 'v1.1',
						shippedVersion: '1.0.0',
					},
				],
			),
		]);

		expect(markup).toContain(
			'1 completed record sits in a later milestone than the one it shipped in.',
		);
		expect(markup).not.toContain('the app is at');
		// The out-of-order sentence beside it agrees in number.
		expect(markup).toContain('1 feature depends on work scheduled');
	});

	test('renders nothing when the roadmap is sound', () => {
		expect(renderCallout([view([])])).toEqual(['']);
	});
});
