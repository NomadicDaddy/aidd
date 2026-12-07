import { type Roadmap, roadmapSchema } from '../roadmap.ts';
import { layoutPrinter } from './render.ts';
import { type ProjectSnapshot, ROADMAP_FILE } from './snapshot.ts';
import { type FileChange, type RawRecord, RecordRefusal } from './types.ts';

/** The roadmap as read: the raw object (written back) and its schema-checked reading. */
export interface RoadmapState {
	parsed: Roadmap;
	raw: RawRecord;
}

/** The project's roadmap, or null when it has none. A broken roadmap refuses the operation. */
export function readRoadmapState(snapshot: ProjectSnapshot): null | RoadmapState {
	if (snapshot.roadmap === null) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(snapshot.roadmap.toString('utf8')) as unknown;
	} catch {
		throw new RecordRefusal(`${ROADMAP_FILE} is not valid JSON`);
	}
	const result = roadmapSchema.safeParse(raw);
	if (!result.success)
		throw new RecordRefusal(`${ROADMAP_FILE} does not match the roadmap schema`);
	return { parsed: result.data, raw: raw as RawRecord };
}

/** The roadmap, refusing when the project has none. */
export function requireRoadmap(snapshot: ProjectSnapshot): RoadmapState {
	const state = readRoadmapState(snapshot);
	if (state === null) throw new RecordRefusal(`the project has no ${ROADMAP_FILE}`);
	return state;
}

/** Refuse a milestone the roadmap does not define. */
export function requireMilestone(state: RoadmapState, milestone: string): void {
	if (state.parsed.milestones[milestone] === undefined) {
		const known = Object.keys(state.parsed.milestones).join(', ');
		throw new RecordRefusal(
			`milestone ${milestone} is not in ${ROADMAP_FILE} (it has: ${known})`,
		);
	}
}

function featuresOf(raw: RawRecord): Record<string, RawRecord> {
	const features = raw.features;
	return features !== null && typeof features === 'object' && !Array.isArray(features)
		? (features as Record<string, RawRecord>)
		: {};
}

/** A copy of the roadmap with `directory`'s entry replaced, or removed when `entry` is null. */
export function withRoadmapEntry(
	raw: RawRecord,
	directory: string,
	entry: null | RawRecord,
): RawRecord {
	const features = { ...featuresOf(raw) };
	if (entry === null) delete features[directory];
	else features[directory] = entry;
	return { ...raw, features };
}

/** `directory`'s roadmap entry as written, or null when it has none. */
export function roadmapEntry(raw: RawRecord, directory: string): null | RawRecord {
	return featuresOf(raw)[directory] ?? null;
}

/** The roadmap file change, or none when the roadmap is unchanged. */
export function roadmapChange(snapshot: ProjectSnapshot, next: RawRecord): FileChange[] {
	if (snapshot.roadmap === null) return [];
	const before = snapshot.roadmap.toString('utf8');
	const after = layoutPrinter(ROADMAP_FILE, before)(next);
	return after === before ? [] : [{ after, before: snapshot.roadmap, path: ROADMAP_FILE }];
}
