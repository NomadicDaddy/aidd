// Which run may start a project's app on its port. Without it, a server one run started is
// indistinguishable from the project's own app to every other run: a parallel run, or a later one
// that finds a server nobody stopped, would check that run's code and data as if they were its own.
// The claim is kept in the project's canonical metadata, where every run looks, for as long as the
// server may be there: a run gives it back only once the port is quiet.
import { ownProcessStartId } from 'aidd-shared/metadata/active-runs';
import { acquireClaim } from 'aidd-shared/metadata/claim-acquire';
import { listClaims } from 'aidd-shared/metadata/feature-lease-claims';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { appDataRoot, makeAppDataRoot, PORT_CLAIMS } from './app-data-copy.ts';

export interface PortClaimant {
	port: number;
	/** The project's canonical checkout. */
	projectDir: string;
	runId: string;
}

function claimsDir({ port, projectDir }: PortClaimant): string {
	return join(appDataRoot(projectDir), PORT_CLAIMS, String(port));
}

function runName(runId: string | undefined): string {
	return runId === undefined ? 'another run' : `another run, ${runId},`;
}

/**
 * Whose server answers on the port, when a run started it. A claim counts whether or not its run is
 * still going: a server can outlive the run that started it.
 * @returns Who may have started it, as the subject of a sentence; undefined when no run claims it.
 */
export async function portClaimedBy(claimant: PortClaimant): Promise<string | undefined> {
	const listed = await listClaims(claimsDir(claimant)).catch(() => null);
	// Claims that can't be read may be another run's.
	if (listed === null) return runName(undefined);
	const { claims } = listed;
	const foreign = claims.find(({ record }) => record?.runId !== claimant.runId);
	if (foreign) return runName(foreign.record?.runId);
	return claims.length > 0 ? 'an earlier iteration of this run' : undefined;
}

/**
 * Claim a port nothing answers on, for this run to start the app there. A claim whose run is gone
 * is dropped.
 * @throws Error naming the run that holds the port.
 */
export async function claimPort(claimant: PortClaimant): Promise<void> {
	await makeAppDataRoot(claimant.projectDir);
	const startId = await ownProcessStartId();
	const attempt = await acquireClaim(claimsDir(claimant), {
		acquiredAt: new Date().toISOString(),
		featureId: `port-${claimant.port}`,
		pid: process.pid,
		runId: claimant.runId,
		...(startId === null ? {} : { startId }),
	});
	if (attempt.acquired) return;
	throw new Error(
		attempt.reason ??
			`${runName(attempt.holder?.runId)} may start it on port ${claimant.port} at the moment`,
	);
}

/**
 * Give this run's claim back, once nothing answers on the port. One that can't be removed is left:
 * it is dropped when this run is gone.
 */
export async function releasePort(claimant: PortClaimant): Promise<void> {
	const dir = claimsDir(claimant);
	try {
		const { claims } = await listClaims(dir);
		for (const { name, record } of claims) {
			if (record?.runId === claimant.runId) await rm(join(dir, name), { force: true });
		}
	} catch {
		// Not worth the iteration's result.
	}
}
