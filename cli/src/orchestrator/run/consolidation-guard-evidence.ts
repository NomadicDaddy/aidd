import type { RunPlan } from 'aidd-shared/plan/types';

import { verifyRealPathWithinRoot } from 'aidd-shared/agent/tools/constants';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { featureRecordMissing } from 'aidd-shared/metadata/store/read-optional';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import type { ConsolidationEvidence, ConsolidationGuardState } from './consolidation-guard.ts';

// The consolidation guard's recovery evidence: each violated finding's exact start bytes and a
// summary naming what happened to it, written the moment a violation is found. Only bytes read
// back and matched are ever reported as a recovery path; a failed write is reported as one.
//
// The writer runs in aidd's own process after the agent's turn, so the agent's write boundary
// does not cover it. It holds its own: every directory stays inside the project and is never an
// existing link, each bundle goes to a directory it creates fresh, and no file is replaced.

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

/** One path step below the project: an existing link is refused, and so is anything already at
 * the bundle directory itself. Returns whether the step still has to be created. */
async function needsCreating(path: string, isBundle: boolean): Promise<boolean> {
	const existing = await lstat(path).catch((error: unknown) => {
		if (featureRecordMissing(error)) return undefined;
		throw error;
	});
	if (existing === undefined) return true;
	if (existing.isSymbolicLink())
		throw new Error(`${path} is a link; evidence is never written through one`);
	if (isBundle) throw new Error(`${path} already exists; evidence never replaces earlier output`);
	if (!existing.isDirectory()) throw new Error(`${path} is not a directory`);
	return false;
}

/** Create the bundle directory, and any missing parent, one step at a time from the project. */
async function createBundleDir(projectDir: string, dir: string): Promise<void> {
	const steps = relative(projectDir, dir).split(sep);
	let current = projectDir;
	for (const [index, step] of steps.entries()) {
		current = join(current, step);
		if (await needsCreating(current, index === steps.length - 1)) await mkdir(current);
	}
	const escape = verifyRealPathWithinRoot(dir, await realpath(projectDir));
	if (escape !== null) throw new Error(escape);
}

/** Write every file new, then read each one back; a bundle counts only when all bytes match. */
async function writeVerified(projectDir: string, dir: string, files: Map<string, Uint8Array>) {
	await createBundleDir(projectDir, dir);
	for (const [name, bytes] of files) await writeFile(join(dir, name), bytes, { flag: 'wx' });
	for (const [name, bytes] of files) {
		const back = await readFile(join(dir, name));
		if (sha256(back) !== sha256(bytes)) throw new Error(`${name} did not read back as written`);
	}
}

/** A later check point that finds more violations writes a whole new bundle beside the first,
 * named by its violation count, rather than changing one already written. */
export async function writeConsolidationEvidence(
	runId: string,
	plan: RunPlan,
	state: ConsolidationGuardState,
): Promise<ConsolidationEvidence> {
	const name = state.evidence === undefined ? runId : `${runId}-${state.violations.length}`;
	const dir = consolidationEvidenceDir(plan.projectDir, name);
	try {
		await writeVerified(plan.projectDir, dir, bundleFiles(runId, state));
		return { path: dir };
	} catch (err) {
		return { failure: `${dir}: ${err instanceof Error ? err.message : String(err)}` };
	}
}
