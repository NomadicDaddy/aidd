import type { AiddMode } from 'aidd-shared/plan/types';

import { AGENT_MARKER_ENV, AGENT_RUN_ID_ENV } from 'aidd-shared/subprocess-env';

/** An agent run was asked for from inside an aidd agent session. */
export class NestedRunError extends Error {}

/**
 * Refuses to start an agent run from inside an aidd agent's own session. A skill written for an
 * outside session (execute-audit and its kin) once did exactly that from a panel skill run: the
 * outer run polled for two hours while the inner one did the work, outside the panel's queue and
 * ceilings and linked to nothing (skill-catalog clause 11 and criterion 15;
 * external-cli-backends clause 23). A validate run starts no agent, so metadata checks such as
 * `--check-features` still work.
 * @param mode - The mode of the run being started.
 * @param env - The environment to read the agent marker from.
 * @throws {NestedRunError} When the marker is set and the run would start an agent.
 */
export function refuseNestedAgentRun(mode: AiddMode, env: NodeJS.ProcessEnv = process.env): void {
	if (env[AGENT_MARKER_ENV] !== '1' || mode === 'validate') return;
	const enclosing = env[AGENT_RUN_ID_ENV] ? `run ${env[AGENT_RUN_ID_ENV]}` : 'an aidd run';
	throw new NestedRunError(
		`this command is running inside the agent session of ${enclosing}, so a ${mode} run ` +
			"started here would be a second run, outside the panel's queue and linked to nothing. " +
			'Launch it from the panel or your own terminal instead; for audits, launch an audit run ' +
			'rather than the execute-audit skill.',
	);
}
