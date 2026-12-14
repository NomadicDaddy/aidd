import type { RunPlan } from 'aidd-shared/plan/types';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ConsolidationEvidence, ConsolidationGuardState } from './consolidation-guard.ts';

// The consolidation guard's recovery evidence: each violated finding's exact start bytes and a
// summary naming what happened to it, written the moment a violation is found. Only bytes read
// back and matched are ever reported as a recovery path; a failed write is reported as one.

const recoveryBoundary =
	'aidd restored nothing. Recover a finding from its preserved start bytes with `aidd records intake`, after checking the record has not been edited since.';

export function consolidationEvidenceDir(projectDir: string, runId: string): string {
	return metadataPath(projectDir, 'reports', 'consolidation-guard', runId);
}

function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function bundleFiles(runId: string, state: ConsolidationGuardState): Map<string, Uint8Array> {
	const files = new Map<string, Uint8Array>();
	for (const violation of state.violations) {
		const finding = state.findings.get(violation.directory);
		if (finding !== undefined) files.set(`${violation.directory}.feature.json`, finding.bytes);
	}
	const summary = {
		recovery: recoveryBoundary,
		runId,
		violations: state.violations.map((violation) => ({
			...violation,
			preserved: `${violation.directory}.feature.json`,
		})),
	};
	files.set('summary.json', new TextEncoder().encode(`${JSON.stringify(summary, null, '\t')}\n`));
	return files;
}

/** Write every file, then read each one back; a bundle counts only when all of its bytes match. */
async function writeVerified(dir: string, files: Map<string, Uint8Array>): Promise<void> {
	await mkdir(dir, { recursive: true });
	for (const [name, bytes] of files) await writeFile(join(dir, name), bytes);
	for (const [name, bytes] of files) {
		const back = await readFile(join(dir, name));
		if (sha256(back) !== sha256(bytes)) throw new Error(`${name} did not read back as written`);
	}
}

export async function writeConsolidationEvidence(
	runId: string,
	plan: RunPlan,
	state: ConsolidationGuardState,
): Promise<ConsolidationEvidence> {
	const dir = consolidationEvidenceDir(plan.projectDir, runId);
	try {
		await writeVerified(dir, bundleFiles(runId, state));
		return { path: dir };
	} catch (err) {
		return { failure: `${dir}: ${err instanceof Error ? err.message : String(err)}` };
	}
}
