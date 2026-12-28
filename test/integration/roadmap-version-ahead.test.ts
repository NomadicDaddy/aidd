import type { Feature } from 'aidd-shared/metadata/features';

import { describe, expect, test } from 'bun:test';
import { roadmapSchema } from 'aidd-shared/metadata/roadmap';
import { findCompletedAheadOfAppVersion } from 'aidd-shared/metadata/roadmap-milestones';
import { describeCompletedAheadOfVersion } from 'aidd-shared/metadata/roadmap-milestones/version-ahead';
import { evaluateFeatureValidation } from 'aidd-shared/metadata/store/validation';

// A completed record placed later than it can have shipped (Phillip #55973, Steward #55992).
// The shapes are the live ones found on 2026-11-17: summon at 1.1.1 with completed records in v1.2
// and v1.7, and deeper at 0.1.0 with completed records in v1.0 and v2.0 beside an MVP bucket.

function record(id: string, extra: Partial<Feature> = {}): Feature {
	return { id, passes: true, status: 'completed', ...extra };
}

function roadmapOf(milestones: string[], placement: Record<string, string>) {
	return roadmapSchema.parse({
		features: Object.fromEntries(
			Object.entries(placement).map(([id, milestone]) => [id, { milestone }]),
		),
		milestones: Object.fromEntries(
			milestones.map((name, index) => [name, { description: name, priority: index + 1 }]),
		),
	});
}

const SUMMON_MILESTONES = ['v1.0', 'v1.1', 'v1.2', 'v1.7', 'Deferred'];

describe('findCompletedAheadOfAppVersion', () => {
	test('summon: unstamped completed records above 1.1.1 are reported, v1.1 is not', () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, {
			'in-v1.1': 'v1.1',
			'in-v1.2': 'v1.2',
			'in-v1.7': 'v1.7',
		});
		const features = [record('in-v1.1'), record('in-v1.2'), record('in-v1.7')];
		const found = findCompletedAheadOfAppVersion(roadmap, features, '1.1.1');
		expect(found.map((entry) => [entry.featureDirectory, entry.milestone])).toEqual([
			['in-v1.2', 'v1.2'],
			['in-v1.7', 'v1.7'],
		]);
		expect(found.every((entry) => entry.expectedMilestone === null)).toBe(true);
	});

	test('deeper: completed records in v1.0 and v2.0 at 0.1.0 are reported, MVP is not', () => {
		const roadmap = roadmapOf(['MVP', 'v1.0', 'v2.0'], {
			foundation: 'MVP',
			later: 'v2.0',
			release: 'v1.0',
		});
		const features = [record('foundation'), record('release'), record('later')];
		const found = findCompletedAheadOfAppVersion(roadmap, features, '0.1.0');
		expect(found.map((entry) => entry.featureDirectory)).toEqual(['later', 'release']);
	});

	test('a correctly placed app reports nothing', () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, { a: 'v1.0', b: 'v1.1' });
		expect(
			findCompletedAheadOfAppVersion(roadmap, [record('a'), record('b')], '1.1.1'),
		).toEqual([]);
	});

	test('a record that says why nothing shipped is not reported; one that says neither is', () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, { neither: 'v1.7', 'tests-only': 'v1.7' });
		const features = [record('neither'), record('tests-only', { shipsNothing: 'only tests' })];
		const found = findCompletedAheadOfAppVersion(roadmap, features, '1.1.1');
		expect(found.map((entry) => entry.featureDirectory)).toEqual(['neither']);
		expect(found.map(describeCompletedAheadOfVersion).join()).toMatch(
			/stamp the version it shipped in .* or say in shipsNothing why nothing shipped/u,
		);
	});

	test('the contract refuses the statement beside a version and on an open record', async () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, { both: 'v1.1', open: 'v1.1' });
		const shipsNothing = 'only tests';
		const result = await evaluateFeatureValidation(
			[
				record('both', { shippedVersion: '1.1.1', shipsNothing }),
				record('open', { passes: false, shipsNothing, status: 'backlog' }),
			],
			() => Promise.resolve(roadmap),
		);
		expect(result.issues.map((issue) => [issue.id, issue.message])).toEqual([
			['both', 'a record carries either shippedVersion or shipsNothing, not both'],
			['open', 'only a completed record can carry shipsNothing'],
		]);
	});

	test('a stamped record is judged by its own version, and only ever pulled back', () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, {
			'forward-only': 'v1.0',
			installer: 'v1.1',
			'right-place': 'v1.1',
		});
		const features = [
			record('installer', { shippedVersion: '1.0.0' }),
			record('right-place', { shippedVersion: '1.1.1' }),
			// Revised later than its milestone: shippedVersion is the latest revision, never moved on.
			record('forward-only', { shippedVersion: '1.1.1' }),
		];
		const found = findCompletedAheadOfAppVersion(roadmap, features, '1.1.1');
		expect(found).toEqual([
			{
				appVersion: '1.1.1',
				expectedMilestone: 'v1.0',
				featureDirectory: 'installer',
				milestone: 'v1.1',
				shippedVersion: '1.0.0',
			},
		]);
	});

	test('unfinished records, unversioned milestones and an app with no version are never judged', () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, {
			deferred: 'Deferred',
			open: 'v1.2',
			later: 'v1.7',
		});
		const features = [
			record('open', { passes: false, status: 'backlog' }),
			record('deferred'),
			record('later'),
		];
		expect(findCompletedAheadOfAppVersion(roadmap, features, '1.1.1')).toEqual([
			expect.objectContaining({ featureDirectory: 'later' }),
		]);
		expect(findCompletedAheadOfAppVersion(roadmap, features, null)).toEqual([]);
	});

	test('an unstamped record in the active milestone is not reported; one past it is (Morticia L1)', () => {
		// aidd's own shape: app 3.8.0 under R5, v3.9 opened and active, a refactor completed in it
		// before the first behaviour merge takes 3.9.1. Beside it, summon's: active v1.1, record in v1.2.
		const roadmap = roadmapOf(['v3.8', 'v3.9', 'v3.10'], {
			'next-milestone-work': 'v3.10',
			'refactor-in-active': 'v3.9',
			'still-open': 'v3.9',
		});
		const features = [
			record('refactor-in-active'),
			record('still-open', { passes: false, status: 'backlog' }),
			record('next-milestone-work'),
		];
		expect(
			findCompletedAheadOfAppVersion(roadmap, features, '3.8.0').map(
				(entry) => entry.featureDirectory,
			),
		).toEqual(['next-milestone-work']);
	});

	test('the exclusions hold for stamped records too (Roger 5Q-1)', () => {
		// The exact shape of the finding: v1.0, v1.1, Deferred, and a record shipped in 1.0.0.
		const milestones = ['v1.0', 'v1.1', 'Deferred'];
		const stamped = [record('shipped-early', { shippedVersion: '1.0.0' })];
		const inV11 = roadmapOf(milestones, { 'shipped-early': 'v1.1' });
		const inDeferred = roadmapOf(milestones, { 'shipped-early': 'Deferred' });
		// Control: with the app's version known and a version-named milestone, it is reported.
		expect(findCompletedAheadOfAppVersion(inV11, stamped, '1.1.1')).toHaveLength(1);
		// An app that declares no version is never judged, stamped or not.
		expect(findCompletedAheadOfAppVersion(inV11, stamped, null)).toEqual([]);
		// Deferred is never judged, stamped or not.
		expect(findCompletedAheadOfAppVersion(inDeferred, stamped, '1.1.1')).toEqual([]);
	});
});

describe('the R5 of #60558: X.Y.0 first, and patch milestones stamp once', () => {
	test('a milestone whose first merge stamped X.Y.0 holds its records; an old X.Y.1 line still does', () => {
		const roadmap = roadmapOf(['v3.9', 'v3.10', 'v3.11'], {
			'first-merge': 'v3.10',
			'old-line': 'v3.9',
			'unstamped-in-v3.10': 'v3.10',
		});
		const features = [
			record('old-line', { shippedVersion: '3.9.1' }),
			record('first-merge', { shippedVersion: '3.10.0' }),
			record('unstamped-in-v3.10'),
		];
		// v3.10 is finished, so it is not the active milestone: only the version bounds judge it.
		expect(findCompletedAheadOfAppVersion(roadmap, features, '3.10.0')).toEqual([]);
		// Control: one patch lower and the unstamped v3.10 record is ahead of the app.
		expect(
			findCompletedAheadOfAppVersion(roadmap, [record('unstamped-in-v3.10')], '3.9.4').map(
				(entry) => entry.featureDirectory,
			),
		).toEqual(['unstamped-in-v3.10']);
	});

	test('a patch milestone holds unstamped work while active, and maps its own stamp to itself', () => {
		const roadmap = roadmapOf(['v1.2', 'v1.2.1', 'v1.3'], {
			'patch-done': 'v1.2.1',
			'patch-open': 'v1.2.1',
			'shipped-in-1.2.0': 'v1.2.1',
			'too-early': 'v1.3',
		});
		const open = record('patch-open', { passes: false, status: 'backlog' });
		// Before its last feature lands: earlier merges stay Unreleased, so its records are unstamped.
		expect(
			findCompletedAheadOfAppVersion(
				roadmap,
				[record('patch-done'), open, record('too-early')],
				'1.2.0',
			).map((entry) => entry.featureDirectory),
		).toEqual(['too-early']);
		// After the stamp: a record shipped in 1.2.1 sits right; one shipped in 1.2.0 belongs in v1.2.
		const found = findCompletedAheadOfAppVersion(
			roadmap,
			[
				record('patch-done', { shippedVersion: '1.2.1' }),
				record('patch-open', { shippedVersion: '1.2.1' }),
				record('shipped-in-1.2.0', { shippedVersion: '1.2.0' }),
			],
			'1.2.1',
		);
		expect(found.map((entry) => [entry.featureDirectory, entry.expectedMilestone])).toEqual([
			['shipped-in-1.2.0', 'v1.2'],
		]);
	});
});

describe('check-features reports a misplaced completed record as a warning', () => {
	test('a warning naming the record, its milestone, the app version and the fix', async () => {
		const roadmap = roadmapOf(SUMMON_MILESTONES, { 'room-history-page': 'v1.2' });
		const result = await evaluateFeatureValidation(
			[record('room-history-page', { description: 'd', title: 't' })],
			() => Promise.resolve(roadmap),
			[],
			() => Promise.resolve('1.1.1'),
		);
		const warning = result.warnings?.find(
			(entry) => entry.id === 'room-history-page' && entry.message.includes('Convention A'),
		);
		expect(warning?.message).toContain("milestone 'v1.2'");
		expect(warning?.message).toContain('1.1.1');
		expect(warning?.message).toContain('stamp the version it shipped in and move it back');
		// Tagged as a roadmap problem, so the validate run's summary line counts it (#56618).
		expect(warning?.path).toBe('.aidd/roadmap.json');
		// A warning, never an issue: the record is valid, only its placement is wrong.
		expect(result.issues.some((issue) => issue.id === 'room-history-page')).toBe(false);
	});
});
