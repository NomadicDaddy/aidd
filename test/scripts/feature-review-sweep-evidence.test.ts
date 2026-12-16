import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { stringifyJson } from '../../scripts/lib/feature-review-sweep/json-repair.ts';
import { normalizeFeature } from '../../scripts/lib/feature-review-sweep/normalize.ts';
import { scanApp } from '../../scripts/lib/feature-review-sweep/scan.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

// The finding contract keeps audit evidence in `description`; there is no verificationEvidence
// field (audits/SEVERITY_CLASSIFICATION.md). The sweep never adds, trims or reports one, and leaves
// a record that already carries it byte-identical
// (remediation-20261120-feature-review-sweep-invents-verification-evidence-field).

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => removeTempTree(root)));
});

function finding(id: string, status: string, description: string): Record<string, unknown> {
	return {
		id,
		title: `Finding ${id}`,
		description,
		category: 'Audit',
		status,
		priority: 3,
		passes: status === 'completed',
		spec: '1. Verify the finding no longer holds.',
		dependencies: [],
		auditSource: 'SECURITY',
		auditSeverity: 'Medium',
		affectedFiles: ['src/a.ts'],
	};
}

const context = {
	dir: 'x',
	dirMap: new Map<string, string>(),
	id: 'x',
	idMap: new Set<string>(),
	titleMap: new Map<string, string[]>(),
};

describe('the sweep and audit evidence', () => {
	test('a backlog finding with a Verified: line gets no new key and keeps its description', () => {
		const description = 'The token leaks. Verified: src/a.ts:12 logs it.';
		const result = normalizeFeature(finding('backlog-one', 'backlog', description), context);

		expect(Object.hasOwn(result.json, 'verificationEvidence')).toBe(false);
		expect(result.json['description']).toBe(description);
		expect(result.actions).toEqual([]);
		expect(result.manualFollowUps).toEqual([]);
	});

	test('a completed finding without evidence is not reported as missing a field', () => {
		const result = normalizeFeature(
			finding('done-one', 'completed', 'Fixed long ago.'),
			context,
		);

		expect(result.actions).toEqual([]);
		expect(result.manualFollowUps).toEqual([]);
	});

	test('a record that already carries verificationEvidence comes out byte-identical', () => {
		const { affectedFiles, ...rest } = finding('carried', 'backlog', 'Verified: src/a.ts:3.');
		const carried = {
			...rest,
			verificationEvidence: '  src/a.ts:3 shows it.  ',
			affectedFiles,
		};
		const rawText = stringifyJson(carried, '\t', '\n');

		const result = normalizeFeature(JSON.parse(rawText) as Record<string, unknown>, context);

		expect(stringifyJson(result.json, '\t', '\n')).toBe(rawText);
		expect(result.actions).toEqual([]);
	});

	test('a sweep over such findings counts no fixes and lists no evidence follow-up', async () => {
		const root = await testTempDir('aidd-feature-review-evidence-');
		roots.push(root);
		for (const record of [
			finding('backlog-one', 'backlog', 'It leaks. Verified: src/a.ts:12.'),
			finding('done-one', 'completed', 'Fixed long ago.'),
		]) {
			const dir = join(root, '.aidd', 'features', String(record['id']));
			await mkdir(dir, { recursive: true });
			await writeFile(join(dir, 'feature.json'), stringifyJson(record, '\t', '\n'));
		}

		const summary = scanApp(
			{ featuresDir: join(root, '.aidd', 'features'), name: 'evidence', root },
			{ apps: null, depth: 'x', dryRun: true, fixMode: 'x', reportOnly: false },
		);

		expect(summary.complianceFixes).toBe(0);
		expect(summary.manualFollowUps.filter((line) => /evidence/i.test(line))).toEqual([]);
	});
});
