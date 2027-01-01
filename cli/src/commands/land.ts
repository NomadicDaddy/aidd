import type { LandReport } from 'aidd-shared/runs/land-report';

import { resolve } from 'node:path';

import { applyLanding } from '../orchestrator/land/land-apply.ts';
import { checkLanding } from '../orchestrator/land/land-check.ts';
import { completeLanded } from '../orchestrator/land/land-complete.ts';
import { refuse } from '../orchestrator/land/land-lease.ts';
import { findHeldPin, noHeldRun } from '../orchestrator/land/land-preconditions.ts';
import { closeSession } from '../orchestrator/land/land-session.ts';
import { checkPending, settleHold } from '../orchestrator/land/land-settle.ts';
import { LAND_USAGE, type LandArgs, parseLandArgs } from './land-args.ts';

function print(report: LandReport, json: boolean): number {
	if (json) {
		console.log(JSON.stringify(report));
		return report.ok ? 0 : 1;
	}
	for (const line of report.lines) (report.ok ? console.log : console.error)(line);
	return report.ok ? 0 : 1;
}

async function check(
	projectDir: string,
	runId: string,
	alreadyIn: string | undefined,
): Promise<LandReport> {
	const pending = await checkPending(projectDir, runId);
	if (pending !== undefined) return pending;
	const pin = await findHeldPin(projectDir, runId);
	return pin === undefined
		? refuse(noHeldRun(projectDir, runId))
		: checkLanding(projectDir, pin, alreadyIn);
}

async function run(args: LandArgs): Promise<LandReport> {
	const input = { ...args, projectDir: resolve(args.projectDir) };
	switch (input.action) {
		case 'apply':
			return applyLanding(input);
		case 'close':
			return closeSession(input);
		case 'complete':
			return completeLanded(input);
		case 'settle':
			return settleHold(input);
		default:
			return check(input.projectDir, input.runId, input.alreadyIn);
	}
}

export async function runLandCommand(argv: string[]): Promise<number> {
	if (argv[0] === '--help' || argv[0] === '-h') {
		console.log(LAND_USAGE);
		return 0;
	}
	const json = argv.includes('--json');
	const args = parseLandArgs(argv.filter((arg) => arg !== '--json'));
	if (typeof args === 'string') {
		console.error(`aidd land: ${args}\n\n${LAND_USAGE}`);
		return 2;
	}
	try {
		return print(await run(args), json);
	} catch (err) {
		return print(
			refuse(`aidd land stopped: ${err instanceof Error ? err.message : String(err)}`),
			json,
		);
	}
}
