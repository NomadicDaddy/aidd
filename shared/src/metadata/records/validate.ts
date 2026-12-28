import { type Feature, featureSchema, type FeatureValidationResult } from '../features.ts';
import { type Roadmap, roadmapSchema } from '../roadmap.ts';
import { missingCopyWarnings } from '../store/note-copies.ts';
import { type FeatureReadFailure } from '../store/read-failures.ts';
import { evaluateFeatureValidation } from '../store/validation.ts';
import { type ProjectSnapshot, ROADMAP_FILE } from './snapshot.ts';
import { type FileChange, RecordRefusal } from './types.ts';

/** The records and roadmap one side of an operation holds, by `.aidd`-relative path. */
type FileContents = Map<string, string>;

const RECORD_FILE = /^features\/([^/]+)\/feature\.json$/u;

function beforeContents(snapshot: ProjectSnapshot): FileContents {
	const files: FileContents = new Map();
	for (const [directory, record] of snapshot.records) {
		files.set(`features/${directory}/feature.json`, record.raw.toString('utf8'));
	}
	if (snapshot.roadmap !== null) files.set(ROADMAP_FILE, snapshot.roadmap.toString('utf8'));
	return files;
}

function afterContents(before: FileContents, changes: FileChange[]): FileContents {
	const files = new Map(before);
	for (const change of changes) {
		if (change.after === null) files.delete(change.path);
		else if (change.path === ROADMAP_FILE || RECORD_FILE.test(change.path)) {
			files.set(change.path, change.after);
		}
	}
	return files;
}

function loadFeatures(files: FileContents): {
	failures: FeatureReadFailure[];
	features: Feature[];
} {
	const failures: FeatureReadFailure[] = [];
	const features: Feature[] = [];
	for (const [path, text] of files) {
		const directory = RECORD_FILE.exec(path)?.[1];
		if (directory === undefined) continue;
		try {
			features.push({ ...featureSchema.parse(JSON.parse(text)), directory });
		} catch (error) {
			failures.push({
				directory,
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}
	features.sort((a, b) => (a.directory ?? a.id).localeCompare(b.directory ?? b.id));
	return { failures, features };
}

function roadmapReader(files: FileContents): () => Promise<Roadmap> {
	const text = files.get(ROADMAP_FILE);
	if (text === undefined) {
		return () => Promise.reject(Object.assign(new Error('no roadmap'), { code: 'ENOENT' }));
	}
	return () => Promise.resolve(roadmapSchema.parse(JSON.parse(text)));
}

/** check-features' rules over one side, with the app version the snapshot read. */
async function evaluate(
	{ appVersion, projectDir }: ProjectSnapshot,
	files: FileContents,
): Promise<FeatureValidationResult> {
	const loaded = loadFeatures(files);
	return evaluateFeatureValidation(
		loaded.features,
		roadmapReader(files),
		loaded.failures,
		() => Promise.resolve(appVersion),
		() => missingCopyWarnings(projectDir, loaded.features),
	);
}

/** One roadmap-mapping fault: a record with no mapping, or a mapping with no record. */
function mappingFaults(files: FileContents): Set<string> {
	const faults = new Set<string>();
	const text = files.get(ROADMAP_FILE);
	if (text === undefined) return faults;
	const mapped = new Set(Object.keys(roadmapSchema.parse(JSON.parse(text)).features));
	const records = new Set([...files.keys()].flatMap((path) => RECORD_FILE.exec(path)?.[1] ?? []));
	for (const directory of records)
		if (!mapped.has(directory)) faults.add(`${directory}: no roadmap mapping`);
	for (const directory of mapped)
		if (!records.has(directory)) faults.add(`${directory}: mapped with no record`);
	return faults;
}

function issueKey(issue: { id: string; message: string; path?: string }): string {
	return `${issue.path ?? ''}|${issue.id}|${issue.message}`;
}

/** The validation an operation's after-state gets, and what it would newly break. */
export interface PlanValidation {
	after: FeatureValidationResult;
	/** Contract issues the after-state has that the before-state did not. */
	introduced: string[];
	/**
	 * Roadmap-mapping faults the after-state has that the before-state did not, plus a missing
	 * roadmap.json, which always refuses: with no roadmap no record can have its one mapping.
	 */
	orphaned: string[];
}

/** Every record needs exactly one mapping, so an after-state with no roadmap.json cannot hold. */
function missingRoadmap(files: FileContents): string[] {
	return files.has(ROADMAP_FILE)
		? []
		: [`${ROADMAP_FILE}: missing, so no record has the one roadmap mapping it needs`];
}

/**
 * Validate the whole project as the operation would leave it, with check-features' own rules.
 * Problems the project already had are reported but do not block; anything new does, and so does
 * a project left without roadmap.json.
 */
export async function validatePlan(
	snapshot: ProjectSnapshot,
	changes: FileChange[],
): Promise<PlanValidation> {
	const beforeFiles = beforeContents(snapshot);
	const afterFiles = afterContents(beforeFiles, changes);
	const before = await evaluate(snapshot, beforeFiles);
	const after = await evaluate(snapshot, afterFiles);
	const known = new Set(before.issues.map(issueKey));
	const introduced = after.issues
		.filter((issue) => !known.has(issueKey(issue)))
		.map((issue) => `${issue.path ?? issue.id}: ${issue.message}`);
	const earlier = mappingFaults(beforeFiles);
	const orphaned = [
		...missingRoadmap(afterFiles),
		...[...mappingFaults(afterFiles)].filter((fault) => !earlier.has(fault)),
	];
	return { after, introduced, orphaned };
}

/** Refuse a plan whose after-state breaks the contract or leaves a mapping orphaned. */
export function requireValid(validation: PlanValidation): void {
	const problems = [...validation.introduced, ...validation.orphaned];
	if (problems.length > 0) {
		throw new RecordRefusal(`the result would not validate:\n  ${problems.join('\n  ')}`);
	}
}
