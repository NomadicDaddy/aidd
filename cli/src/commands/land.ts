import type { HeldRunPin } from 'aidd-shared/runs/held-runs';

import { resolve } from 'node:path';

import type { LandReport } from '../orchestrator/land/land-check.ts';

import { applyLanding } from '../orchestrator/land/land-apply.ts';
import { checkLanding } from '../orchestrator/land/land-check.ts';
import { findHeldPin } from '../orchestrator/land/land-preconditions.ts';
import { LAND_USAGE, parseLandArgs } from './land-args.ts';

function print(report: LandReport): number {
	for (const line of report.lines) (report.ok ? console.log : console.error)(line);
	return report.ok ? 0 : 1;
}

/** The run's held pin, or why there is none to land. */
async function loadPin(projectDir: string, runId: string): Promise<HeldRunPin | string> {
	try {
		const pin = await findHeldPin(projectDir, runId);
		return pin ?? `no held run ${runId} in ${projectDir}'s run ledger or held pin files`;
	} catch (err) {
		return `the held pin could not be read: ${err instanceof Error ? err.message : String(err)}`;
	}
}

export async function runLandCommand(argv: string[]): Promise<number> {
	if (argv[0] === '--help' || argv[0] === '-h') {
		console.log(LAND_USAGE);
		return 0;
	}
	const args = parseLandArgs(argv);
	if (typeof args === 'string') {
		console.error(`aidd land: ${args}\n\n${LAND_USAGE}`);
		return 2;
	}
	const projectDir = resolve(args.projectDir);
	const pin = await loadPin(projectDir, args.runId);
	if (typeof pin === 'string') return print({ lines: [pin], ok: false });
	if (!args.apply) return print(await checkLanding(projectDir, pin));
	const { expectHead, expectRef } = args;
	return print(await applyLanding({ expectHead, expectRef, pin, projectDir }));
}
