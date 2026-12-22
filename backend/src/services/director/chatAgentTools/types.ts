import type { ChatAgentAction } from 'aidd-shared';
import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import type { RunLaunchRequest } from '../../../types.ts';

/**
 * The capabilities the agentic Director chat can invoke. Kept as a structural interface (not the
 * concrete services) so the agent loop stays decoupled and unit-testable with a fake context, and so
 * the service-graph wiring can adapt the real services without a circular import.
 */
export interface ChatAgentLaunchedRun {
	id: string;
	mode: string;
	projectName: string;
}

export interface ChatAgentToolContext {
	dismissSuggestion(id: string): Promise<void>;
	getFleetSummary(): Promise<unknown>;
	getProjectDetail(projectId: string): Promise<unknown>;
	getRecipe(recipeId: string): Promise<unknown>;
	getRun(id: string): Promise<unknown>;
	killRun(id: string): Promise<void>;
	launchRun(input: RunLaunchRequest, launcher: RunLauncher): Promise<ChatAgentLaunchedRun>;
	/**
	 * Launches on behalf of the person who asked. `alreadyRunning` marks the case where something
	 * else — the Director's own auto-launcher — had already claimed it, so the agent can report what
	 * is true rather than taking credit for a run it did not start.
	 */
	launchSuggestion(
		id: string,
		launcher: RunLauncher,
	): Promise<{
		alreadyRunning?: true;
		id: string;
		pipelineSessionId?: string;
		runId?: string;
	}>;
	listProjects(): Promise<unknown>;
	listSuggestions(): Promise<unknown>;
	readRunOutput(id: string): Promise<unknown>;
	resolveDiscoveredProject(projectId: string): Promise<string>;
	startCycle(
		launcher: RunLauncher,
		input: { directive?: string; sessionId?: string },
	): Promise<{ cycleId: string }>;
	stopRun(id: string): Promise<void>;
}

export interface DispatchContext {
	allowFileEdits: boolean;
	/** Who sent the message this turn answers; every launch the turn makes records it. */
	launcher: RunLauncher;
	sessionId: string;
}

export interface DispatchResult {
	action: ChatAgentAction;
	resultText: string;
}
