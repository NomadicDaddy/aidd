/** What a launch form can offer under "Hold for review", decided by the server's launch rules. */
export interface HoldOption {
	/** Its sessions always hold, whether or not the person asks. */
	required: boolean;
	/** Why it can't hold, in words that follow "Not available for this recipe: ". */
	unavailable?: string;
}

/** Work an ended session left on a held branch that nobody has landed. */
export interface PipelineHeldWork {
	branch: string;
	command: string;
}
