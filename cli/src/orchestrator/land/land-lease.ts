// The lease every `aidd land` step that writes runs under: the project's checkout lease, and no aidd
// run active in the project.

import type { LandRefusal, LandReport } from 'aidd-shared/runs/land-report';

import { acquireCheckoutLease } from 'aidd-shared/metadata/checkout-leases';
import { activeRunIds } from 'aidd-shared/metadata/records/guards';

export function refuse(...lines: string[]): LandReport {
	return { lines, ok: false };
}

/** A refusal the panel has its own words for. */
export function refuseAs(refusal: LandRefusal | undefined, ...lines: string[]): LandReport {
	return { lines, ok: false, refusal };
}

/** Run `body` while holding the checkout lease; refuses when it is held, or a run is active. */
export async function withLandLease(
	projectDir: string,
	runId: string,
	body: () => Promise<LandReport>,
): Promise<LandReport> {
	const lease = await acquireCheckoutLease({
		executionDir: projectDir,
		pid: process.pid,
		runId: `land-${runId}`,
	});
	if (!lease.acquired) {
		return refuseAs(
			'busy',
			`the project checkout is leased (${lease.reason ?? `run ${lease.holder?.runId ?? 'unknown'}`})`,
		);
	}
	try {
		const active = await activeRunIds(projectDir);
		if (active.length > 0)
			return refuseAs('busy', `an aidd run is active in this project: ${active.join(', ')}`);
		return await body();
	} finally {
		await lease.release();
	}
}
