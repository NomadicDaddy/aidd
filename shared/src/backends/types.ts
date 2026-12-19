import type { BackendName } from '../plan/types.ts';

export interface PromptInput {
	cwd: string;
	heuristicMode?: 'default' | 'planning';
	model?: string;
	reasoningEffort?: string;
	/** The work's result contract needs an AIDD_RESULT marker (coding, audit and directive work,
	 * not phases), so the native loop asks once for a final answer that has none. Other backends
	 * cannot be asked mid-turn and do not read it. */
	resultRequired?: true;
	simulation?: boolean;
	text: string;
	thinking?: boolean;
	thinkingLevel?: string;
	/** The boundary the native tools stay inside, when wider than `cwd` (RunPlan.workspaceRoot).
	 * Other backends have their own sandbox and do not read it. */
	workspaceRoot?: string;
}

export type AgentErrorReason =
	| 'aborted'
	| 'idle'
	| 'parse'
	// provider_flagged: a provider content-policy refusal (error text mentions "flagged") —
	// still an error, but classified apart from infrastructure provider failures so it is
	// accounted separately.
	| 'provider_flagged'
	| 'provider'
	| 'rate_limit'
	| 'spawn'
	| 'unknown';

export interface AgentErrorEvent {
	/** False for a recognized advisory; undefined is fail-closed but not explicitly fatal. */
	fatal?: boolean;
	meta?: unknown;
	reason: AgentErrorReason;
	type: 'error';
}

export type AgentEvent =
	| { afterMs: number; type: 'idle_warning' }
	// callId: the backend's own id for one call, when it reports one, so a result can be paired with
	// its call even when calls interleave (subagents) or never report back.
	| { args: unknown; callId?: string; tool: string; type: 'tool_call' }
	| { backend: BackendName; pid?: number; type: 'started' }
	| {
			cachedTokens?: number;
			costUsd?: number;
			inputTokens?: number;
			outputTokens?: number;
			reasoningTokens?: number;
			type: 'usage';
	  }
	| { callId?: string; exitCode?: number; result: unknown; tool: string; type: 'tool_result' }
	// Incremental live-console text streamed mid-turn (native backend SSE). Presentation-only:
	// the turn's canonical full text still arrives as one `assistant_text`, so delta events are
	// excluded from transcripts/result parsing and consumed only by live renderers.
	| { chunk: string; kind: 'reasoning' | 'text'; type: 'assistant_delta' }
	| { chunk: string; stream: 'stderr' | 'stdout'; type: 'raw_log' }
	| { chunk: string; type: 'assistant_text' }
	| { exitCode: number; filesModified: string[]; type: 'done' }
	| { raw?: unknown; resetAt?: string; type: 'rate_limit' }
	| AgentErrorEvent;

export interface CLIBackend {
	readonly idleDefaults: {
		killMs: number;
		nudgeMs: number;
	};
	readonly name: BackendName;
	runPrompt(input: PromptInput, signal: AbortSignal): AsyncIterable<AgentEvent>;
}
