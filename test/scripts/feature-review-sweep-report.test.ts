import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { ValidatorResult } from '../../scripts/lib/feature-review-sweep/types.ts';

import { buildPerAppReport } from '../../scripts/lib/feature-review-sweep/report.ts';
import { scanApp } from '../../scripts/lib/feature-review-sweep/scan.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => removeTempTree(root)));
});

async function reportWith(validator: ValidatorResult): Promise<string> {
	const root = await testTempDir('aidd-feature-review-sweep-report-');
	roots.push(root);
	await mkdir(join(root, '.aidd', 'features'), { recursive: true });
	const summary = scanApp(
		{ featuresDir: join(root, '.aidd', 'features'), name: 'sample', root },
		{ apps: null, depth: 'x', dryRun: true, fixMode: 'x', reportOnly: false },
	);
	return buildPerAppReport({ ...summary, validator });
}

const BANNER = [
	'==============================================================================',
	'Feature JSON Validation: D:\\applications\\sample',
	'==============================================================================',
	'Total files:         3',
	'Valid:               1',
	'Invalid:             2',
];

describe('feature review sweep validator detail', () => {
	test('names every issue, not the Issues header, and leaves warnings out', async () => {
		const stdout = [
			...BANNER,
			'Issues:',
			'  - first-record: Feature must be assigned to a roadmap milestone',
			'  - second-record: status is not a known value',
			'Warnings:',
			'  - third-record: Notes hold 9000 characters (over 3000)',
		].join('\n');
		const report = await reportWith({ ok: false, skipped: false, status: 7, stdout });
		expect(report).toContain(
			'- Detail: first-record: Feature must be assigned to a roadmap milestone; second-record: status is not a known value',
		);
		expect(report).not.toContain('- Detail: Issues:');
		expect(report).not.toContain('third-record');
	});

	test('falls back to the first line that is not part of the banner', async () => {
		const stdout = [...BANNER, 'Warnings:', 'roadmap.json could not be parsed'].join('\n');
		const report = await reportWith({ ok: false, skipped: false, status: 1, stdout });
		expect(report).toContain('- Detail: roadmap.json could not be parsed');
	});

	test('says when the validator printed nothing', async () => {
		const report = await reportWith({ ok: false, skipped: false, status: 1 });
		expect(report).toContain('- Detail: no validator output captured');
	});

	// The backlog-semantic-fixes count only ever counted the verificationEvidence backfill, which the
	// sweep no longer does, so the report has no such line.
	test('has no backlog semantic fixes line', async () => {
		const report = await reportWith({ ok: true, skipped: false, status: 0, stdout: '' });
		expect(report).toContain('- Compliance/schema fixes:');
		expect(report.toLowerCase()).not.toContain('semantic fixes');
	});
});
