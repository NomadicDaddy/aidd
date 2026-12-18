import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MATURITY_SKIP_FILE } from 'aidd-shared/metadata/maturity';
import { metadataPath } from 'aidd-shared/metadata/paths';

import { testTempDir } from '../_helpers/temp.ts';
import {
	completeLadderProject,
	computeLadder,
	LADDER_AUDIT,
	writeAuditCatalog,
} from './_helpers/maturity-ladder.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// Evidence coverage, scored end to end: what the figure counts, what leaves its denominator, and
// what stays in it uncovered. A second audit with no report gives the ladder one gap to waive.

const MISSING_AUDIT = 'TESTING';
const cleanup: string[] = [];

afterEach(async () => {
	for (const dir of cleanup.splice(0)) await removeTempTree(dir);
});

async function ladderWithGap(waivers: object | null) {
	const projectDir = await testTempDir('aidd-coverage-project-');
	const catalogDir = await testTempDir('aidd-coverage-catalog-');
	cleanup.push(projectDir, catalogDir);
	await writeAuditCatalog(catalogDir, [LADDER_AUDIT, MISSING_AUDIT]);
	const artifactCheck = await completeLadderProject(projectDir);
	if (waivers) {
		await mkdir(metadataPath(projectDir), { recursive: true });
		await writeFile(
			join(metadataPath(projectDir), MATURITY_SKIP_FILE),
			JSON.stringify(waivers),
		);
	}
	return computeLadder(projectDir, catalogDir, artifactCheck, [LADDER_AUDIT, MISSING_AUDIT]);
}

describe('evidence coverage', () => {
	test('control: an unreported audit is a missing row, owed next, and counted uncovered', async () => {
		const maturity = await ladderWithGap(null);
		const { applicable, covered, missing } = maturity.coverage;
		expect(missing).toBe(1);
		expect(covered).toBe(applicable - 1);
		expect(maturity.percent).toBeLessThan(100);
		expect(maturity.auditCoverage).toMatchObject({ applicable: 2, fresh: 1, missing: 1 });
		expect(maturity.state).toBe('gap');
		expect(maturity.nextAction?.auditName).toBe(MISSING_AUDIT);
	});

	test('a not-applicable audit leaves the denominator, and keeps its reason', async () => {
		const control = await ladderWithGap(null);
		const maturity = await ladderWithGap({
			reasons: { [`audit:${MISSING_AUDIT}`]: 'No test suite by design' },
			skip: [`audit:${MISSING_AUDIT}`],
		});
		expect(maturity.coverage.applicable).toBe(control.coverage.applicable - 1);
		expect(maturity.coverage.notApplicable).toBe(1);
		expect(maturity.coverage.covered).toBe(maturity.coverage.applicable);
		expect(maturity.percent).toBe(100);
		const row = maturity.stages
			.flatMap((stage) => stage.artifacts)
			.find((artifact) => artifact.label === MISSING_AUDIT);
		expect(row?.status).toBe('skipped');
		expect(row?.waiver).toEqual({ kind: 'not_applicable', text: 'No test suite by design' });
	});

	test('a deferred audit stays in the denominator uncovered, but is not owed next', async () => {
		const control = await ladderWithGap(null);
		const maturity = await ladderWithGap({
			deferred: { [`audit:${MISSING_AUDIT}`]: 'After the fixtures land' },
			skip: [],
		});
		// Coverage still counts it against the project ...
		expect(maturity.coverage.applicable).toBe(control.coverage.applicable);
		expect(maturity.coverage.covered).toBe(control.coverage.covered);
		expect(maturity.coverage.deferred).toBe(1);
		expect(maturity.percent).toBe(control.percent);
		expect(maturity.auditCoverage).toMatchObject({ applicable: 2, deferred: 1, fresh: 1 });
		// ... while the ladder treats the decision as settled, so Next does not chase it.
		const audited = maturity.stages.find((stage) => stage.id === 'audited');
		expect(audited?.status).toBe('complete');
		expect(audited?.deferred).toBe(1);
		expect(maturity.nextAction).toBeNull();
		const row = audited?.artifacts.find((artifact) => artifact.label === MISSING_AUDIT);
		expect(row?.status).toBe('deferred');
		expect(row?.audit?.deferred).toBe(true);
		expect(row?.waiver).toEqual({ kind: 'deferred', text: 'After the fixtures land' });
	});

	test('delivery is reported beside coverage, not folded into it', async () => {
		const maturity = await ladderWithGap(null);
		expect(maturity.features).toEqual({ open: 1, passing: 0, total: 1 });
	});
});
