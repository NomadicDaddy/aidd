import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { runCredentialDisclosure } from '../../scripts/check-credential-disclosure.ts';
import { runWebDbIntegrity } from '../../scripts/check-web-db-integrity.ts';
import { findSkipPrinter, namesSkipReport } from '../../scripts/smokestack/lib/gate/skip-reach.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

// A gate's whole-run [SKIP] reaches the smokestack runner only through SMOKESTACK_SKIP_REPORT, or
// the runner counts the skip as a pass (gate-conventions.md, "Zero examined items"; smokestack
// record gc5-skip-half-becomes-a-finding, Phillip #81957).

const REPO_ROOT = join(import.meta.dir, '..', '..');

describe('a skipping gate hands its reason back to its entry point', () => {
	test('check:web-db-integrity with no database', async () => {
		const directory = await testTempDir('aidd-skip-web-db-');
		try {
			const reasons: string[] = [];
			const code = await runWebDbIntegrity(join(directory, 'absent.db'), (reason) => {
				reasons.push(reason);
			});
			expect(code).toBe(0);
			expect(reasons).toEqual([
				'Web database integrity check: data/aidd-panel.db does not exist.',
			]);
		} finally {
			await removeTempTree(directory);
		}
	});

	test('check:credential-disclosure with no artifacts', async () => {
		const directory = await testTempDir('aidd-skip-credential-');
		try {
			const reasons: string[] = [];
			const code = await runCredentialDisclosure({
				onSkip: (reason) => reasons.push(reason),
				root: directory,
			});
			expect(code).toBe(0);
			expect(reasons).toHaveLength(1);
			expect(reasons[0]).toStartWith('check:credential-disclosure -- no retained artifacts');
		} finally {
			await removeTempTree(directory);
		}
	});
});

describe('the entry point writes the report the runner reads', () => {
	test('check:credential-disclosure writes its reason as one line when it skips', async () => {
		const directory = await testTempDir('aidd-skip-credential-run-');
		const report = join(directory, 'step.skip');
		try {
			const run = Bun.spawnSync(
				[
					'bun',
					join(REPO_ROOT, 'scripts', 'check-credential-disclosure.ts'),
					'--root',
					directory,
				],
				{ env: { ...process.env, SMOKESTACK_SKIP_REPORT: report } },
			);
			expect(run.exitCode).toBe(0);
			expect(run.stdout.toString()).toContain('[SKIP] check:credential-disclosure');
			const written = readFileSync(report, 'utf8');
			expect(written).toStartWith('check:credential-disclosure -- no retained artifacts');
			expect(written.endsWith('\n')).toBe(true);
			expect(written.trimEnd().includes('\n')).toBe(false);
		} finally {
			await removeTempTree(directory);
		}
	});
});

describe("smokestack's GC5 scan", () => {
	test.each(['scripts/check-credential-disclosure.ts', 'scripts/check-web-db-integrity.ts'])(
		'%s prints a [SKIP] and reads the report',
		(gate) => {
			expect(findSkipPrinter(REPO_ROOT, gate)).toBe(gate);
			expect(namesSkipReport(readFileSync(join(REPO_ROOT, gate), 'utf8'))).toBe(true);
		},
	);

	test('check:source-install no longer reaches postinstall.ts', () => {
		expect(findSkipPrinter(REPO_ROOT, 'scripts/check-source-install.ts')).toBeNull();
	});
});
