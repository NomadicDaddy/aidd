import { join } from 'node:path';

import { assessFoldSource } from './eligibility.ts';
import { checkFoldedSpec, type FoldReplacement } from './fold-spec.ts';
import { noteDate, recordChange, withNote } from './record-edit.ts';
import { readRoadmapState, roadmapChange, roadmapEntry, withRoadmapEntry } from './roadmap-edit.ts';
import {
	type ProjectSnapshot,
	readOptional,
	recordFolderFiles,
	recordPath,
	requireRecord,
	ROADMAP_FILE,
} from './snapshot.ts';
import { type FileChange, type RawRecord, type RecordPlan, RecordRefusal } from './types.ts';

/** Every file in the record's folder, removed, plus its roadmap mapping. */
async function removalChanges(snapshot: ProjectSnapshot, directory: string): Promise<FileChange[]> {
	requireRecord(snapshot, directory);
	const files: FileChange[] = [];
	for (const path of await recordFolderFiles(snapshot, directory)) {
		files.push({
			after: null,
			before: await readOptional(join(snapshot.metadataDir, path)),
			path,
		});
	}
	const roadmap = readRoadmapState(snapshot);
	if (roadmap === null) return files;
	if (roadmapEntry(roadmap.raw, directory) === null) {
		throw new RecordRefusal(
			`${ROADMAP_FILE} does not map ${directory}; nothing would remove both`,
		);
	}
	return [...files, ...roadmapChange(snapshot, withRoadmapEntry(roadmap.raw, directory, null))];
}

/** Plan `remove`: a record's folder and its roadmap mapping, together. */
export async function planRemove(snapshot: ProjectSnapshot, feature: string): Promise<RecordPlan> {
	const changes = await removalChanges(snapshot, feature);
	const removed = changes.filter((change) => change.after === null).length;
	return {
		changes,
		id: feature,
		operation: 'remove',
		summary: [`remove ${feature}: ${removed} file(s) and its roadmap mapping`],
	};
}

export interface FoldOptions {
	finding: string;
	/** What of the target's old spec the new one changes or drops on purpose. */
	replaces?: FoldReplacement[];
	/** The target's whole new spec: the old one with the finding's requirements merged into it. */
	spec: string;
	target: string;
}

function unionFiles(target: RawRecord, finding: RawRecord): string[] | undefined {
	const listed = [target.affectedFiles, finding.affectedFiles].flatMap((value) =>
		Array.isArray(value)
			? value.filter((item): item is string => typeof item === 'string')
			: [],
	);
	return listed.length === 0 ? undefined : [...new Set(listed)].sort();
}

function foldedTarget(target: RawRecord, finding: RawRecord, input: FoldInput): RawRecord {
	const files = unionFiles(target, finding);
	const next: RawRecord = {
		...target,
		...(files === undefined ? {} : { affectedFiles: files }),
		spec: input.options.spec.trimEnd(),
		updatedAt: input.now.toISOString(),
	};
	const replaced = input.replaced === null ? '' : ` ${input.replaced}`;
	return withNote(
		next,
		`${noteDate(input.now)}: folded ${input.options.finding} ` +
			`(sha256 ${input.sha256}); its record and roadmap mapping were removed. Its lasting ` +
			`requirements are in this spec, and a finding's history in .aidd/findings-ledger.jsonl.${replaced}`,
	);
}

interface FoldInput {
	now: Date;
	options: FoldOptions;
	/** The note's sentence on what was replaced on purpose, if anything was. */
	replaced: null | string;
	sha256: string;
}

function requireEligible(snapshot: ProjectSnapshot, options: FoldOptions): string {
	if (options.finding === options.target)
		throw new RecordRefusal('a record cannot fold into itself');
	const finding = requireRecord(snapshot, options.finding);
	const verdict = assessFoldSource(finding.raw);
	if (!verdict.eligible) {
		throw new RecordRefusal(
			`${recordPath(options.finding)} cannot be folded: ${verdict.reason}`,
		);
	}
	if (options.spec.trim() === '') throw new RecordRefusal('the folded spec is empty');
	return verdict.sha256;
}

/**
 * Plan `fold`: the finding's requirements land in the target (as the caller's merged spec), then
 * the finding's folder and roadmap mapping are removed. Only a completed, passing finding folds,
 * and only into a spec that keeps everything the target had, but for what `replaces` names.
 */
export async function planFold(
	snapshot: ProjectSnapshot,
	options: FoldOptions,
	now: Date,
): Promise<RecordPlan> {
	const sha256 = requireEligible(snapshot, options);
	const target = requireRecord(snapshot, options.target).value;
	const finding = requireRecord(snapshot, options.finding).value;
	const before = typeof target.spec === 'string' ? target.spec : '';
	const spec = checkFoldedSpec(options.target, before, options.spec, options.replaces ?? []);
	const next = foldedTarget(target, finding, { now, options, replaced: spec.note, sha256 });
	const removal = await removalChanges(snapshot, options.finding);
	return {
		changes: [recordChange(snapshot, options.target, next), ...removal],
		id: options.finding,
		operation: 'fold',
		summary: [
			`fold ${options.finding} into ${options.target}, then remove ${options.finding}`,
			spec.summary,
		],
	};
}
