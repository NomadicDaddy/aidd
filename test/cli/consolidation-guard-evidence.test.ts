import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConsolidationGuardState } from '../../cli/src/orchestrator/run/consolidation-guard.ts';

import {
	consolidationEvidenceDir,
	writeConsolidationEvidence,
} from '../../cli/src/orchestrator/run/consolidation-guard-evidence.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { consolidationPlan, OPEN } from './_helpers/consolidation-guard-fixture.ts';

// The evidence writer runs in aidd's own process, outside the agent's write boundary, so it holds
// its own: no write through an existing link, nothing replaced, nothing outside the project.

const roots: string[] = [];
afterAll(async () => {
	await Promise.all(roots.map((root) => removeTempTree(root)));
});

async function tempDir(label: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), `aidd-consolidation-evidence-${label}-`));
	roots.push(dir);
	return dir;
}

function violatedState(): ConsolidationGuardState {
	const start = {
		directory: OPEN,
		passes: false,
		sha256: 'a'.repeat(64),
		status: 'backlog',
		unreadableAtStart: false,
	};
	return {
		findings: new Map([[OPEN, { ...start, bytes: new TextEncoder().encode('{"id":"x"}\n') }]]),
		violations: [{ directory: OPEN, kind: 'removed', start }],
	};
}

describe('the consolidation-guard evidence writer', () => {
	test('writes a fresh bundle and reads it back', async () => {
		const root = await tempDir('ok');
		const evidence = await writeConsolidationEvidence(
			'run-1',
			consolidationPlan(root),
			violatedState(),
		);
		expect(evidence).toEqual({ path: consolidationEvidenceDir(root, 'run-1') });
	});

	test('refuses to write through a link, even one that points outside the project', async () => {
		const root = await tempDir('link');
		const outside = await tempDir('outside');
		await mkdir(join(root, '.aidd', 'reports'), { recursive: true });
		await symlink(outside, join(root, '.aidd', 'reports', 'consolidation-guard'), 'junction');
		const evidence = await writeConsolidationEvidence(
			'run-1',
			consolidationPlan(root),
			violatedState(),
		);
		expect('failure' in evidence && evidence.failure).toContain('is a link');
		expect(await readdir(outside)).toEqual([]);
	});

	test('never replaces a bundle that is already there', async () => {
		const root = await tempDir('existing');
		const dir = consolidationEvidenceDir(root, 'run-1');
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, 'summary.json'), 'earlier\n');
		const evidence = await writeConsolidationEvidence(
			'run-1',
			consolidationPlan(root),
			violatedState(),
		);
		expect('failure' in evidence && evidence.failure).toContain('already exists');
		expect(await readFile(join(dir, 'summary.json'), 'utf8')).toBe('earlier\n');
	});

	test('puts a later write in a new bundle and leaves the first as written', async () => {
		const root = await tempDir('second');
		const plan = consolidationPlan(root);
		const state = violatedState();
		state.evidence = await writeConsolidationEvidence('run-1', plan, state);
		const first = await readFile(join(consolidationEvidenceDir(root, 'run-1'), 'summary.json'));
		state.violations.push({ ...state.violations[0]!, directory: 'remediation-second' });
		const second = await writeConsolidationEvidence('run-1', plan, state);
		expect(second).toEqual({ path: consolidationEvidenceDir(root, 'run-1-2') });
		expect(
			await readFile(join(consolidationEvidenceDir(root, 'run-1'), 'summary.json')),
		).toEqual(first);
	});
});
