import type { ModeContext } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';

import { assistantText } from 'aidd-shared/orchestrator/result';
import { questionFromText, writeRunQuestion } from 'aidd-shared/runs/run-question';

/**
 * Keep the question of a run that stopped for a person, for its session's page. It goes to the
 * project itself, never to a separate copy. Without one, the page shows the run's own reason.
 * @param context The run's context.
 * @param result What the agent said.
 */
export async function keepQuestion(context: ModeContext, result: AgentRunResult): Promise<void> {
	const question = questionFromText(assistantText(result.events));
	if (question === undefined || context.runId === undefined) return;
	const projectDir = context.findingLedgerStore?.projectDir ?? context.projectDir;
	try {
		await writeRunQuestion(projectDir, context.runId, question);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.warn(`[question] could not be kept: ${message}`);
	}
}
