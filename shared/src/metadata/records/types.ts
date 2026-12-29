// Shared shapes for `aidd records`: one audited command for every change to a project's `.aidd`
// records (record-changes-through-one-aidd-command, Phillip #80741). An operation is planned in
// memory as a list of whole-file changes, checked, and only then archived, staged and published.

/** The operations the command offers. */
export type RecordOperation = 'app' | 'change' | 'close' | 'fold' | 'intake' | 'remove';

/** One file an operation writes. Paths run from the project's `.aidd` directory, with `/`. */
export interface FileChange {
	/** The new content, or null when the operation removes the file. */
	after: null | string;
	/** The bytes on disk when the plan was made, or null when the file did not exist. */
	before: Buffer | null;
	path: string;
}

/** What an operation will do, before anything is written. */
export interface RecordPlan {
	changes: FileChange[];
	/** The record the operation is about; names the archive folder. */
	id: string;
	operation: RecordOperation;
	/** Plain lines describing the change, printed above the per-file table. */
	summary: string[];
}

/**
 * The operation was refused before anything was written: an active run, a changed file, a missing
 * record, an invalid result. The project is exactly as it was.
 */
export class RecordRefusal extends Error {
	override readonly name = 'RecordRefusal';
}

/**
 * A publish failed part way and every file already published was restored from the archive. The
 * project matches its before state; `path` names the file whose write failed. `leftovers` lists
 * the stage files (paths from the project root) that could not be removed after the restore.
 */
export class RecordPublishFailure extends Error {
	override readonly name = 'RecordPublishFailure';
	readonly path: string;
	readonly leftovers: string[];

	constructor(path: string, cause: unknown, leftovers: string[]) {
		const detail = cause instanceof Error ? cause.message : String(cause);
		super(`could not publish ${path}: ${detail}`, { cause });
		this.path = path;
		this.leftovers = leftovers;
	}
}

/**
 * A publish failed and the restore from the archive failed too. Nothing more is removed: the
 * archive and any staged files stay as evidence, and `steps` says how to restore by hand.
 */
export class RecordRestoreFailure extends Error {
	override readonly name = 'RecordRestoreFailure';
	readonly steps: string[];

	/** `unconfirmed` names each path the restore could not confirm, and why when it was unreadable. */
	constructor(failedPath: string, unconfirmed: string[], steps: string[]) {
		const paths = unconfirmed.join(', ');
		super(
			`could not publish ${failedPath}, and the restore could not confirm the before state of ${paths}`,
		);
		this.steps = steps;
	}
}

/**
 * Archiving or staging stopped for `cause`, and removing what the apply had created left
 * `leftovers` (paths from the project root). Nothing was published, so the live files are as they
 * were. `cause` is the failure to report; the leftovers are reported beside it, never instead.
 */
export class RecordCleanupIncomplete extends Error {
	override readonly name = 'RecordCleanupIncomplete';
	readonly leftovers: string[];

	constructor(cause: unknown, leftovers: string[]) {
		const detail = cause instanceof Error ? cause.message : String(cause);
		super(`${detail}; the cleanup could not remove ${leftovers.join(', ')}`, { cause });
		this.leftovers = leftovers;
	}
}

/** A JSON object as read from disk: key order and unknown fields kept as they are. */
export type RawRecord = Record<string, unknown>;
