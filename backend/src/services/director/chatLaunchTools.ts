import type { WebDatabase } from '../../db/client.ts';
import type { RunService } from '../runService.ts';
import type { ChatAgentToolContext } from './chatAgentTools.ts';
import type { DirectorCycleService } from './cycleService.ts';
import type { DirectorSuggestionService } from './suggestionService.ts';

import { launchSuggestionForOperator, refuseManualOnlyChatLaunch } from './operatorLaunch.ts';

type ChatLaunchTools = Pick<ChatAgentToolContext, 'launchRun' | 'launchSuggestion' | 'startCycle'>;

/**
 * The chat agent's launch tools. Each takes the launcher of the message its turn answers, so the
 * runs a chat turn starts record who sent that message, as the caller's claim.
 *
 * The services are read through getters: the suggestion and cycle services are built after the
 * tool context, and a tool is only dispatched at chat time, long after construction completes.
 * @param deps The database, the run service, and getters for the suggestion and cycle services.
 * @param deps.cycles Reads the cycle service.
 * @param deps.db The web database.
 * @param deps.runService The run service that launches runs.
 * @param deps.suggestions Reads the suggestion service.
 * @returns The `launchRun`, `launchSuggestion` and `startCycle` members of the tool context.
 */
export function chatLaunchTools(deps: {
	cycles: () => DirectorCycleService;
	db: WebDatabase;
	runService: RunService;
	suggestions: () => DirectorSuggestionService;
}): ChatLaunchTools {
	const { db, runService } = deps;
	return {
		launchRun: async (input, launcher) => {
			// The chat agent launches on a request somebody made a moment ago: it is a proxy
			// for a person, not a background trigger, so its runs are recorded as operator work.
			const run = await runService.launchRun(input, { initiator: 'operator', launcher });
			return { id: run.id, mode: run.mode, projectName: run.projectName };
		},
		launchSuggestion: async (id, launcher) => {
			// A manual-only recipe is refused here, before the claim; the web route is not.
			await refuseManualOnlyChatLaunch(db, id);
			// Same absorption a person gets on the web route: the agent is asking on somebody's
			// behalf, so losing the race to the Director's own launcher is not a failure to
			// report — but it is also not a launch to take credit for, hence alreadyRunning.
			const outcome = await launchSuggestionForOperator(db, id, () =>
				deps.suggestions().launchSuggestion(id, { initiator: 'operator', launcher }),
			);
			return {
				id,
				...(outcome.claimedElsewhere ? { alreadyRunning: true as const } : {}),
				...(outcome.launch?.kind === 'pipeline'
					? { pipelineSessionId: outcome.launch.pipelineSessionId }
					: {}),
				...(outcome.launch?.kind === 'run' ? { runId: outcome.launch.runId } : {}),
			};
		},
		startCycle: (launcher, input) => deps.cycles().startCycle(launcher, input),
	};
}
