/** What a launch form can offer under "Hold for review", decided by the server's launch rules. */
export interface HoldOption {
	/** Its sessions always hold, whether or not the person asks. */
	required: boolean;
	/** Why it can't hold, in words that follow "Not available for this recipe: ". */
	unavailable?: string;
}

/** Where a finished run's work waits on a held branch, as its details show it. */
export interface RunHeldWork {
	branch: string;
	/** For a run outside a session only; a session's report shows its own. */
	command?: string;
	/** The branch's head now, which later steps of a session may have moved. */
	head: string;
	includesThisRun: boolean;
	worktree: string;
}

/** Work an ended session left on a held branch that nobody has landed. */
export interface PipelineHeldWork {
	branch: string;
	command: string;
}
