import type { SessionOutcome } from 'aidd-shared/pipeline/sessionOutcomeLabels';
import type { LandRefusal } from 'aidd-shared/runs/land-report';
import type { LookList } from 'aidd-shared/runs/look-list';
import type { AiCoAuthor, OpenRefusal, RecordChange } from 'aidd-shared/runs/look-types';
import type { RunQuestion } from 'aidd-shared/runs/run-question';
import type { SentPoint, SentRound } from 'aidd-shared/runs/sent-points';

/**
 * 'stopping' is a session whose Stop was asked for while a run it owns was still working: the run
 * ends at its iteration boundary, and the session holds its place until then.
 */
export type PipelineSessionStatus =
	| 'completed_with_failures'
	| 'completed'
	| 'failed'
	| 'queued'
	| 'running'
	| 'stopped'
	| 'stopping';

export type PipelineStepPhase = 'post-hook' | 'pre-hook' | 'step';

/**
 * What kind of attempt a persisted step row is: an ordinary dispatch (the first one and every
 * retry after it) or the auto-fix run launched between two ordinary attempts. `phase` cannot carry
 * this — it reads 'step' on both.
 */
export type PipelineStepAttemptKind = 'auto-fix' | 'ordinary';

export type PipelineStepStatus =
	'completed' | 'failed' | 'queued' | 'running' | 'skipped' | 'stopped';

export interface PipelineExecutionIdentity {
	backend: null | string;
	model: null | string;
	provider: null | string;
	reasoningEffort: null | string;
}

export interface PipelineActiveTopLevelStep {
	sequenceNumber: number;
	stepName: string;
}

export type RecipeStepOnFailure = 'auto-fix' | 'continue' | 'stop';

export type RecipeStepType = 'aidd-cli' | 'recipe-ref' | 'shell' | 'skill';

export interface RecipeParameterDefinition {
	defaultValue?: string;
	description?: string;
	name: string;
}

export type RecipeConfigValue =
	{ [key: string]: RecipeConfigValue } | boolean | null | number | RecipeConfigValue[] | string;

export interface RecipeStepDefinition {
	configJson: Record<string, RecipeConfigValue>;
	/** On an `aidd-cli` step: a session of this recipe always holds its work for review. */
	hold?: true;
	id: string;
	name: string;
	onFailure?: RecipeStepOnFailure;
	postHookJson?: Record<string, RecipeConfigValue>;
	preHookJson?: Record<string, RecipeConfigValue>;
	retryCount?: number;
	stepType: RecipeStepType;
	/** Run this step only when the resolved string parameter exactly matches `equals`. */
	when?: { equals: string; parameter: string };
	/** What a session that holds its work for review does with this step: `skip` leaves it out, and
	 * `only` leaves it out of every other session, and of one that has held nothing yet. */
	whenHeld?: 'only' | 'skip';
}

export interface RecipeDefinition {
	description?: string;
	id: string;
	metadataOnly?: boolean;
	name: string;
	parameters: RecipeParameterDefinition[];
	steps: RecipeStepDefinition[];
	system?: boolean;
}

/** Held work of an ended session that nobody has landed, for a list. */
export interface SessionHeldTask {
	branch: string;
	/** The title of the task it completed; null when it completed none or several. */
	title: null | string;
}

export interface PipelineSessionRecord {
	activeTopLevelStep: null | PipelineActiveTopLevelStep;
	completedAt: null | number;
	completedTopLevelSteps: number;
	durationMs: null | number;
	errorMessage: null | string;
	executionIdentities: PipelineExecutionIdentity[];
	/** Null when the session holds no work, or once it has landed. */
	heldTask: null | SessionHeldTask;
	id: string;
	/**
	 * What the finished session came to, with the sentence that says so; null while it still runs.
	 * Worked out on every read (sessionOutcomes.ts), never stored.
	 */
	outcome: null | SessionOutcome;
	/**
	 * Steps that failed on their own, at any depth: every failed step except one that failed only
	 * because this session's stop ended it (aidd-shared/pipeline/stepStop). A stopped session with
	 * any reads "Stopped with failures"; the stored status stays `stopped`.
	 */
	ownStepFailures: number;
	parametersJson: string;
	/**
	 * How many of this session's runs parked their feature instead of completing it. Non-zero on a
	 * session whose every step succeeded, which is the point: it qualifies a green session that is
	 * not actually finished.
	 */
	parkedWorkRuns: number;
	projectName: string;
	projectPath: string;
	recipeId: string;
	recipeName: string;
	recipeSha256: null | string;
	scheduledTaskExecutionId?: null | string;
	/**
	 * Top-level steps that were recorded as skipped instead of running: a `when` condition that did
	 * not match, or the steps after a coding step that found no work. Counted apart from
	 * `completedTopLevelSteps`, which stays a count of steps that actually ran, so a session that
	 * ended early reads as "1 of 4 completed, 3 skipped" rather than as a stalled one.
	 */
	skippedTopLevelSteps: number;
	startedAt: number;
	status: PipelineSessionStatus;
	/** When Stop was asked for; null when it never was. */
	stopRequestedAt: null | number;
	totalSteps: number;
}

export interface PipelineStepResultRecord {
	/** NULL on rows that are not attempts (hooks, skipped steps) and on rows written before 0003. */
	attemptKind: null | PipelineStepAttemptKind;
	/** One-based ordinal within the logical step. NULL wherever `attemptKind` is NULL. */
	attemptNumber: null | number;
	completedAt: null | number;
	depth: number;
	displayOrder: number;
	durationMs: null | number;
	errorMessage: null | string;
	executionIdentity: null | PipelineExecutionIdentity;
	exitCode: null | number;
	id: string;
	outputSummary: null | string;
	parentStepResultId: null | string;
	phase: PipelineStepPhase;
	runId: null | string;
	sequenceNumber: number;
	sessionId: string;
	startedAt: null | number;
	status: PipelineStepStatus;
	stepDefinitionId: null | string;
	stepName: string;
	stepType: 'hook' | RecipeStepType;
}

/** What a launch form can offer under "Hold for review" (pipeline/heldRecipe.ts). */
export interface RecipeHoldOption {
	/** Its sessions always hold, whether or not the person asks. */
	required: boolean;
	/** Why it can't hold, in words that follow "Not available for this recipe: ". */
	unavailable?: string;
}

/** Work an ended session left on a held branch that nobody has landed. */
export interface PipelineHeldWork {
	branch: string;
	/** The `aidd land` command for it. */
	command: string;
}

/** Where held work stands towards the project it would land in. */
export interface LandingStand {
	/** The project has moved on: its version isn't part of the held one anymore. */
	behind: boolean;
	/** Another run works in the project. */
	busy: boolean;
	/** The checked-out branch and its commit; null when no branch is checked out, or once landed. */
	destination: { ref: string; tip: string } | null;
	/** The work has landed, and its task is still open. */
	taskOpen: boolean;
}

/** What the page showed when "Land it" was pressed. */
export type LandSessionRequest = { head: string } & Pick<LandingStand, 'destination'>;

/** What became of "Land it". */
export interface SessionLanding {
	/** aidd's own words for a refusal, or for why the task is still open. */
	detail: string;
	landed: boolean;
	refusal: 'failed' | 'question' | 'unsaved' | LandRefusal | null;
	taskOpen: boolean;
}

/** What a person wrote on the page, and the version they looked at. */
export interface SendBackRequest {
	/** The version the page showed; null for an answer when nothing had been built. */
	head: null | string;
	points: Omit<SentPoint, 'id'>[];
	/** What the person found good, in the page's own names; no later round asks it again. */
	settled: string[];
}

/** The points a session works on, or worked on. */
export type SessionRound = Pick<SentRound, 'points' | 'settled' | 'title'>;

/** The question of a session that asked before it had built anything. */
export interface SessionAsked {
	/** The session that went on with the answer. */
	answeredBy: null | string;
	question: null | RunQuestion;
	/** The titles of the tasks that wait for the answer. */
	tasks: string[];
}

/** What became of "Send back": the session that works on the points, or why none started. */
export type SessionSending =
	| { detail: ''; refusal: null; sessionId: string }
	| { detail: string; refusal: 'question' | OpenRefusal; sessionId: null };

/** What a person looks at in a session's held work, and after it has landed. */
export interface PipelineSessionLook extends LandingStand {
	/** The held commits that name an AI as co-author; null when git could not read them. */
	aiCoAuthors: AiCoAuthor[] | null;
	branch: string;
	/** The `aidd land` command; null once the work has landed. */
	command: null | string;
	/** The newest session that worked on this after points were sent back; null when it is this one. */
	continuedBy: null | string;
	/** The folder of the held copy. */
	dir: string;
	head: string;
	landedAt: null | string;
	/** The list for exactly this version, or null when the last step left none that can be shown. */
	list: LookList | null;
	madeAt: null | string;
	/** Why there is no list. */
	problems: string[];
	/** What a run asked, while it waits for the answer. */
	question: null | RunQuestion;
	recordChanges: RecordChange[];
	/** The tasks of the work; landing closes those it completed. */
	records: { closes: boolean; description: string; id: string; title: string }[];
	/** Files the last run left uncommitted in the held copy. */
	unsaved: string[];
}

/** A picture (as a data URL) or a log that a session's list names. */
export interface SessionEvidence {
	content: string;
	kind: 'picture' | 'text';
	/** Only the end of a long log is there. */
	truncated: boolean;
}

/** Where a finished run's work waits on a held branch, as its details show it. */
export interface RunHeldWork {
	branch: string;
	/** The `aidd land` command, for a run outside a session; a session's report shows its own. */
	command?: string;
	/** The branch's head now, which later steps of a session may have moved. */
	head: string;
	/** Whether this run's own work is on the branch, rather than only earlier steps'. */
	includesThisRun: boolean;
	worktree: string;
}

export interface PipelineSessionReport {
	/** Present while a question waits that belongs to no held work, and once it was answered. */
	asked?: SessionAsked;
	/** Present while the held branch waits, unless the session's error already says where it is. */
	held?: PipelineHeldWork;
	recipeSteps: RecipeStepDefinition[];
	/** Present for a session that points were sent back to. */
	round?: SessionRound;
	session: PipelineSessionRecord;
	stepResults: PipelineStepResultRecord[];
}
