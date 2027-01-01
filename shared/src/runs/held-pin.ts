// A held run's pin: the branch, head and worktree `aidd land` lands, and for a hold a whole pipeline
// session works on, who may still touch it.

/** An `.aidd` file a person kept as it was when they settled a hold's interrupted publication. */
export interface SettledFile {
	at: string;
	path: string;
	sha256: string;
}

/** The run working in the held worktree now. It counts only while its process is alive. */
export interface HoldOwner {
	pid: number;
	runId: string;
	startId?: string;
}

/** A person's word that the session won't come back, so the hold may land without it ending. */
export interface HoldClosed {
	at: string;
	reason: string;
}

/** One time the work was sent back: the session that went on with it, from which version. */
export interface HoldRound {
	at: string;
	head: string;
	session: string;
}

/** One iteration file of the held worktree, as its last publication copied it. */
export interface HeldIterationFile {
	name: string;
	sha256: string;
}

export interface HeldRunPin {
	base: string;
	branch: string;
	closedBy?: HoldClosed;
	dir: string;
	guarded: string[];
	head: string;
	iterations?: HeldIterationFile[];
	owner?: HoldOwner;
	/** The publication that wrote this pin, so recovery can tell whether it finished. */
	publication?: string;
	/** Every session the ended hold was opened to again, oldest first. */
	rounds?: HoldRound[];
	runId: string;
	/** The pipeline session whose steps may still join; cleared when it ends. */
	session?: string;
	settled?: SettledFile[];
	/** The branch checked out when the run started, which its work is meant for; absent when none was. */
	target?: string;
}

const REQUIRED = ['base', 'branch', 'dir', 'head', 'runId'] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function hasStrings(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
	return isRecord(value) && fields.every((field) => typeof value[field] === 'string');
}

function isListOf(fields: readonly string[]): (value: unknown) => boolean {
	return (value) => Array.isArray(value) && value.every((item) => hasStrings(item, fields));
}

function isOwner(value: unknown): boolean {
	if (!hasStrings(value, ['runId']) || !Number.isInteger(value['pid'])) return false;
	return value['startId'] === undefined || typeof value['startId'] === 'string';
}

const OPTIONAL: readonly [keyof HeldRunPin, (value: unknown) => boolean][] = [
	['closedBy', (value) => hasStrings(value, ['at', 'reason'])],
	['iterations', isListOf(['name', 'sha256'])],
	['owner', isOwner],
	['publication', (value) => typeof value === 'string'],
	['rounds', isListOf(['at', 'head', 'session'])],
	['session', (value) => typeof value === 'string'],
	['settled', isListOf(['at', 'path', 'sha256'])],
	['target', (value) => typeof value === 'string'],
];

/** A whole held pin, or undefined when any field is missing or of the wrong type. Its fields come
 * back in one fixed order, so two equal pins serialize the same. */
export function parseHeldPin(pin: unknown): HeldRunPin | undefined {
	if (!hasStrings(pin, REQUIRED) || !isStringArray(pin['guarded'])) return undefined;
	const { base, branch, dir, guarded, head, runId } = pin as unknown as HeldRunPin;
	const optional: Record<string, unknown> = {};
	for (const [field, valid] of OPTIONAL) {
		if (pin[field] === undefined) continue;
		if (!valid(pin[field])) return undefined;
		optional[field] = pin[field];
	}
	return { base, branch, dir, guarded, head, runId, ...optional };
}
