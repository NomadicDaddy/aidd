import { FEATURE_ID_PATTERN } from '../features/types.ts';
import { withFeatureMilestone } from '../roadmap-milestones/version-mapping.ts';
import { applyCreationStatusPolicy } from '../store/status-policy.ts';
import { asFeature } from './record-edit.ts';
import { newFilePrinter } from './render.ts';
import {
	requireMilestone,
	requireRoadmap,
	roadmapChange,
	roadmapEntry,
	type RoadmapState,
	withRoadmapEntry,
} from './roadmap-edit.ts';
import { type ProjectSnapshot, recordPath, ROADMAP_FILE } from './snapshot.ts';
import { type RawRecord, type RecordPlan, RecordRefusal } from './types.ts';

export interface IntakeOptions {
	milestone: string;
	/** The new record, as JSON text: the caller's file. */
	record: string;
}

function parseIntakeRecord(text: string): { directory: string; record: RawRecord } {
	let value: unknown;
	try {
		value = JSON.parse(text) as unknown;
	} catch {
		throw new RecordRefusal('the intake record is not valid JSON');
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new RecordRefusal('the intake record must be a JSON object');
	}
	const record = value as RawRecord;
	return { directory: requireRecordId(record.id), record };
}

/**
 * The id names the record's folder and its archive folder, so it is held to the store's id
 * pattern here, before any path is built from it: no separators, no dots, nothing outside .aidd.
 */
function requireRecordId(id: unknown): string {
	if (typeof id !== 'string' || id.trim() === '') {
		throw new RecordRefusal('the intake record needs an id; its folder is named after it');
	}
	if (!FEATURE_ID_PATTERN.test(id)) {
		throw new RecordRefusal(
			`the intake id ${JSON.stringify(id)} is not a record id: it names the record's folder, ` +
				'so it must be a slug such as notes-grid or remediation-20261201-say-what-failed',
		);
	}
	return id;
}

function refuseExisting(snapshot: ProjectSnapshot, roadmap: RoadmapState, directory: string): void {
	if (snapshot.records.has(directory)) {
		throw new RecordRefusal(`${recordPath(directory)} already exists`);
	}
	if (roadmapEntry(roadmap.raw, directory) !== null) {
		throw new RecordRefusal(`${ROADMAP_FILE} already maps ${directory}`);
	}
}

/**
 * The store's rules for a new record, applied to the raw object: both timestamps when absent, the
 * milestone's priority when it has none, and the approval-parking status policy.
 */
async function stampNewRecord(
	snapshot: ProjectSnapshot,
	roadmap: RoadmapState,
	directory: string,
	input: { milestone: string; now: Date; record: RawRecord },
): Promise<{ notes: string[]; record: RawRecord }> {
	const stamp = input.now.toISOString();
	const priority = roadmap.parsed.milestones[input.milestone]?.priority;
	const record: RawRecord = {
		...input.record,
		createdAt: input.record.createdAt ?? stamp,
		updatedAt: input.record.updatedAt ?? stamp,
		...(input.record.priority === undefined && priority !== undefined ? { priority } : {}),
	};
	// The policy reads the record's milestone from the roadmap, so it is shown the mapping intake
	// is about to add; with the mapping present it never needs the feature list.
	const mapped = withFeatureMilestone(roadmap.parsed, directory, input.milestone);
	const parked = await applyCreationStatusPolicy(asFeature(record, directory), {
		featureExists: () => Promise.resolve(snapshot.records.has(directory)),
		listFeatures: () => Promise.resolve([]),
		readRoadmap: () => Promise.resolve(mapped),
	});
	if (parked.status === record.status) return { notes: [], record };
	return {
		notes: [
			`status ${String(record.status)} becomes ${String(parked.status)}: new planned work ` +
				'beyond MVP is filed for approval, as the store files it',
		],
		record: { ...record, status: parked.status },
	};
}

/** Plan `intake`: a new record and its roadmap mapping to an existing milestone, together. */
export async function planIntake(
	snapshot: ProjectSnapshot,
	options: IntakeOptions,
	now: Date,
): Promise<RecordPlan> {
	const roadmap = requireRoadmap(snapshot);
	requireMilestone(roadmap, options.milestone);
	const { directory, record } = parseIntakeRecord(options.record);
	refuseExisting(snapshot, roadmap, directory);
	const stamped = await stampNewRecord(snapshot, roadmap, directory, {
		milestone: options.milestone,
		now,
		record,
	});
	const dependencies = Array.isArray(stamped.record.dependencies)
		? { dependencies: stamped.record.dependencies }
		: {};
	const nextRoadmap = withRoadmapEntry(roadmap.raw, directory, {
		...dependencies,
		milestone: options.milestone,
	});
	const path = recordPath(directory);
	const model = snapshot.roadmap?.toString('utf8') ?? null;
	return {
		changes: [
			{ after: newFilePrinter(ROADMAP_FILE, model)(stamped.record), before: null, path },
			...roadmapChange(snapshot, nextRoadmap),
		],
		id: directory,
		operation: 'intake',
		summary: [
			`new record ${directory} in milestone ${options.milestone}, status ${String(stamped.record.status)}`,
			...stamped.notes,
		],
	};
}
