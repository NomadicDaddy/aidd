import type { AgentEvent } from 'aidd-shared/backends/types';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';

import { emitRunLogLine } from './run-log.ts';

/** Once the backend is gone: record the server its agent started to verify against, and log it. */
export async function settleVerificationServer(
	acc: RunAccumulator,
	deps: OrchestratorDeps,
	events: readonly AgentEvent[],
): Promise<void> {
	const line = await acc.appVerifier?.settle(events);
	if (line !== undefined) await emitRunLogLine(deps, line);
}
