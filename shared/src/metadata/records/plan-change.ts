import { shipsNothingIssue, withoutStaleStatement } from '../features/ships-nothing.ts';
import { acceptanceDropIssue } from '../features/statuses.ts';
import {
	shippedMilestoneOverride,
	withFeatureMilestone,
} from '../roadmap-milestones/version-mapping.ts';
import { applyCompletionTimestamp } from '../store/status-policy.ts';
import { ledgerChange } from './ledger-edit.ts';
import {
	applyMergePatch,
	asFeature,
	noteDate,
	recordChange,
	requireDifferent,
	withNote,
} from './record-edit.ts';
import {
	readRoadmapState,
	requireMilestone,
	roadmapChange,
	roadmapEntry,
	type RoadmapState,
	withRoadmapEntry,
} from './roadmap-edit.ts';
import { type ProjectSnapshot, requireRecord } from './snapshot.ts';
import { type FileChange, type RawRecord, type RecordPlan, RecordRefusal } from './types.ts';

/** What `change` does to one record. Every part is optional; at least one must change it. */
export interface ChangeOptions {
	feature: string;
	/** A milestone to move the record's roadmap mapping to. */
	milestone?: string;
	/** Notes to append, in order. */
	notes?: string[];
	/** A JSON merge patch, applied first. */
	patch?: RawRecord;
	/** Fields to set, applied after the patch. */
	set?: RawRecord;
	/** Fields to remove, applied last. */
	unset?: string[];
}

/** The patch, then the set fields, then the removals, then the notes, in that order. */
function appliedEdits(current: RawRecord, options: ChangeOptions): RawRecord {
	const patched = options.patch === undefined ? current : applyMergePatch(current, options.patch);
	let next: RawRecord = { ...patched, ...options.set };
	for (const key of options.unset ?? []) delete next[key];
	for (const note of options.notes ?? []) next = withNote(next, note);
	return next;
}

function editedRecord(current: RawRecord, options: ChangeOptions, now: Date): RawRecord {
	const next = appliedEdits(current, options);
	if ('id' in next && next.id !== current.id) {
		throw new RecordRefusal('change cannot rename a record: its id names its folder');
	}
	// A dated write, unless the caller set the stamp themselves.
	return options.set?.updatedAt === undefined ? { ...next, updatedAt: now.toISOString() } : next;
}

/** The store's completion rule: stamp completedAt on entry to completed, drop it on reopen. */
function withCompletionStamp(
	current: RawRecord,
	next: RawRecord,
	directory: string,
	now: Date,
): RawRecord {
	const stamped = applyCompletionTimestamp(
		asFeature(next, directory),
		asFeature(current, directory),
		now,
	);
	if (stamped.completedAt === undefined) {
		const { completedAt: _dropped, ...rest } = next;
		return rest;
	}
	return { ...next, completedAt: stamped.completedAt };
}

/**
 * The roadmap after a record change: a requested milestone move, the record's dependencies kept in
 * step where its entry lists them, and the store's move of completed work to the milestone of the
 * version it shipped in.
 */
function nextRoadmap(
	state: RoadmapState,
	directory: string,
	record: RawRecord,
	milestone: string | undefined,
): RawRecord {
	const entry = roadmapEntry(state.raw, directory);
	if (entry === null) throw new RecordRefusal(`roadmap.json does not map ${directory}`);
	let next: RawRecord = { ...entry };
	if (milestone !== undefined) {
		requireMilestone(state, milestone);
		next = { ...next, milestone };
	}
	if ('dependencies' in next && Array.isArray(record.dependencies)) {
		next = { ...next, dependencies: record.dependencies };
	}
	const placed = withFeatureMilestone(state.parsed, directory, String(next.milestone));
	const shipped = shippedMilestoneOverride(placed, asFeature(record, directory));
	if (shipped !== null) next = { ...next, milestone: shipped };
	return withRoadmapEntry(state.raw, directory, next);
}

/** Plan `change`: set, remove or patch fields, append notes, or move the record's milestone. */
export function planChange(
	snapshot: ProjectSnapshot,
	options: ChangeOptions,
	now: Date,
	operation: 'change' | 'close' = 'change',
): RecordPlan {
	const directory = options.feature;
	const current = requireRecord(snapshot, directory).value;
	const edited = editedRecord(current, options, now);
	const record = withoutStaleStatement(withCompletionStamp(current, edited, directory, now));
	// A statement this change makes is judged as given; one an earlier completion left goes with it.
	const stated = edited.shipsNothing === current.shipsNothing ? record : edited;
	const refused = acceptanceDropIssue(current, record) ?? shipsNothingIssue(stated);
	if (refused !== undefined) throw new RecordRefusal(`${directory}: ${refused}`);
	const change = recordChange(snapshot, directory, record);
	requireDifferent(change);
	const roadmap = readRoadmapState(snapshot);
	const changes: FileChange[] = [
		change,
		...(roadmap === null
			? []
			: roadmapChange(snapshot, nextRoadmap(roadmap, directory, record, options.milestone))),
		...ledgerChange(snapshot, directory, { next: record, previous: current }, now),
	];
	const changed = Object.keys({ ...current, ...record }).filter(
		(key) => JSON.stringify(current[key]) !== JSON.stringify(record[key]),
	);
	return {
		changes,
		id: directory,
		operation,
		summary: [`${directory}: ${changed.sort().join(', ')} change`],
	};
}

/** What `close` records: the merge commit, and the version that shipped it when there is one. */
export interface CloseOptions {
	/** Who accepted the work, for a record that waits for acceptance. */
	acceptedBy?: string;
	commit: string;
	/** The evidence of that acceptance. */
	evidence?: string;
	feature: string;
	note?: string;
	shippedVersion?: string;
	/** Why nothing shipped, for work users never receive. */
	shipsNothing?: string;
}

function closeNote(options: CloseOptions, now: Date): string {
	const shipped =
		options.shippedVersion === undefined ? '' : `, shipped in ${options.shippedVersion}`;
	const nothing =
		options.shipsNothing === undefined ? '' : `, shipped nothing (${options.shipsNothing})`;
	const accepted = options.acceptedBy === undefined ? '' : `, accepted by ${options.acceptedBy}`;
	const extra = options.note === undefined ? '' : ` ${options.note}`;
	return `${noteDate(now)}: completed in ${options.commit}${shipped}${nothing}${accepted}.${extra}`;
}

/**
 * The acceptance a record that waits for one is closed with. A record carrying an
 * acceptanceContext is closed only with both --accepted-by and --evidence, and the flags are refused
 * for any other record, so acceptance is never recorded for work that did not wait for it.
 */
function closeAcceptance(
	current: RawRecord,
	options: CloseOptions,
	now: Date,
): RawRecord | undefined {
	const given = options.acceptedBy !== undefined || options.evidence !== undefined;
	if (current.acceptanceContext === undefined) {
		if (given) {
			throw new RecordRefusal(
				`${options.feature} does not wait for acceptance, so --accepted-by and --evidence do not apply`,
			);
		}
		return undefined;
	}
	if (options.acceptedBy === undefined || options.evidence === undefined) {
		throw new RecordRefusal(
			`${options.feature} waits for acceptance: close it with --accepted-by and --evidence`,
		);
	}
	return { at: now.toISOString(), by: options.acceptedBy, evidence: options.evidence };
}

/** The version a close records, or the reason nothing shipped; both together are refused later. */
function shippingFields(current: RawRecord, options: CloseOptions): RawRecord {
	const { feature, shippedVersion, shipsNothing } = options;
	const shipped = current.shippedVersion;
	if (shippedVersion !== undefined && shipped !== undefined && shipped !== shippedVersion) {
		throw new RecordRefusal(`${feature} already shipped in ${String(shipped)}`);
	}
	return {
		...(shippedVersion === undefined ? {} : { shippedVersion }),
		...(shipsNothing === undefined ? {} : { shipsNothing }),
	};
}

/** Plan `close`: completed, passing, shippedVersion or shipsNothing, and a dated note naming the
 * merge commit. */
export function planClose(snapshot: ProjectSnapshot, options: CloseOptions, now: Date): RecordPlan {
	if (!/^[0-9a-f]{7,64}$/u.test(options.commit)) {
		throw new RecordRefusal(`--commit ${options.commit} is not a commit hash`);
	}
	const current = requireRecord(snapshot, options.feature).value;
	const set: RawRecord = {
		...shippingFields(current, options),
		passes: true,
		status: 'completed',
	};
	const acceptance = closeAcceptance(current, options, now);
	if (acceptance !== undefined) set.acceptance = acceptance;
	return planChange(
		snapshot,
		{
			feature: options.feature,
			notes: [closeNote(options, now)],
			set,
			unset: ['blockingContext'],
		},
		now,
		'close',
	);
}
