// The `aidd records` bundle a consolidate-features run calls from inside itself
// (records-command-in-aidd-runs). Each run builds it afresh from the running aidd's own source into
// the project's gitignored `.aidd/bin/`, so the command the run calls is always the version that
// started it. The run records the bundle's sha256 in its active-run record, and only a process
// started from a file with that hash can claim the in-run exemption. The record is writable by
// the run's agent, so this catches a stale or stray bundle, not a determined edit: the
// consolidation guard is the boundary.
import type { RunPlan } from 'aidd-shared/plan/types';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { CONSOLIDATION_SKILL_ID } from 'aidd-shared/metadata/records/run-identity';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const ENTRY = join(import.meta.dir, '..', 'records-bundle-entry.ts');

/** Where the bundle is staged, relative to the project. */
export const RECORDS_BUNDLE_RELATIVE = '.aidd/bin/aidd-records.js';

/**
 * Whether a run is a consolidate-features directive run, the only one the bundle is built for.
 * @param plan - The run's plan.
 * @returns True for a consolidation run.
 */
export function isConsolidationRun(plan: RunPlan): boolean {
	return (
		plan.mode === 'directive' &&
		plan.driver?.driverKind === 'skill' &&
		plan.driver.driverId === CONSOLIDATION_SKILL_ID
	);
}

/**
 * Build the records bundle into the project's `.aidd/bin/` and return the sha256 of the bytes
 * written. The hash is taken from the build output, not read back from disk.
 * @param projectDir - The project the run writes.
 * @returns The bundle's sha256.
 */
export async function stageRecordsBundle(projectDir: string): Promise<string> {
	const result = await Bun.build({ entrypoints: [ENTRY], target: 'bun' });
	const [output] = result.outputs;
	if (!result.success || output === undefined) {
		throw new Error(`the records bundle did not build: ${result.logs.join('; ')}`);
	}
	const bytes = new Uint8Array(await output.arrayBuffer());
	const target = metadataPath(projectDir, 'bin', 'aidd-records.js');
	await mkdir(dirname(target), { recursive: true });
	await writeFile(target, bytes);
	return createHash('sha256').update(bytes).digest('hex');
}
