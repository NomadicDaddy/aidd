export const orchestratorExitCodes = {
	aborted: 124,
	consolidationGuard: 79,
	flailing: 75,
	generalError: 1,
	idleTimeout: 71,
	mergeConflictParked: 77,
	missingResult: 73,
	noAssistant: 70,
	providerError: 72,
	providerFlagged: 78,
	rateLimited: 74,
	stagedReferenceCommitted: 80,
	success: 0,
	validationError: 7,
	writeAllowlistViolation: 76,
} as const;

const exitCodeLabels: Record<number, string> = {
	[orchestratorExitCodes.aborted]: 'aborted (stop, kill, or wall-clock timeout)',
	[orchestratorExitCodes.consolidationGuard]:
		'consolidation guard: an open finding was removed, broken or completed',
	[orchestratorExitCodes.flailing]: 'flailing (repeated non-productive iterations)',
	[orchestratorExitCodes.generalError]: 'general error',
	[orchestratorExitCodes.idleTimeout]: 'idle timeout',
	[orchestratorExitCodes.mergeConflictParked]:
		'parked: the run work is kept for a person (merge conflict, refused landing or held for review)',
	[orchestratorExitCodes.missingResult]: 'no AIDD_RESULT emitted',
	[orchestratorExitCodes.noAssistant]: 'no assistant output',
	[orchestratorExitCodes.providerError]: 'provider error',
	[orchestratorExitCodes.providerFlagged]: 'provider flagged (content-policy refusal)',
	[orchestratorExitCodes.rateLimited]: 'rate limited',
	[orchestratorExitCodes.stagedReferenceCommitted]:
		'staged-reference guard: the run committed a skill reference aidd staged',
	[orchestratorExitCodes.validationError]: 'validation gate failed',
	[orchestratorExitCodes.writeAllowlistViolation]: 'write allowlist violated',
};

/** Human label for an orchestrator exit code, so summaries can lead with the classified
 * reason instead of a bare number. Undefined for success and unknown codes. */
export function describeOrchestratorExitCode(code: number): string | undefined {
	return exitCodeLabels[code];
}
