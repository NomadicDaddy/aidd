import type { FeatureReadFailure } from './read-failures.ts';

import {
	type Feature,
	type FeatureValidationResult,
	validateFeatureCollection,
	validateFeatureContract,
} from '../features.ts';
import {
	describeCompletedAheadOfVersion,
	findCompletedAheadOfAppVersion,
} from '../roadmap-milestones/version-ahead.ts';
import {
	describeRoadmapError,
	evaluateRoadmapCodingGate,
	isMissingRoadmap,
	type Roadmap,
} from '../roadmap.ts';

// The fleet's milestone names (Phillip #39003): a version (v1.0, v1.1.1) or one of two buckets.
// Only the version forms take part in shipped-version placement (version-mapping.ts).
const MILESTONE_NAME = /^(?:MVP|Deferred|v\d+\.\d+(?:\.\d+)?)$/u;

// Combine per-feature contract issues, collection-level issues/warnings, and the
// roadmap-assignment gate into a single validation result. `readRoadmap` is injected so
// the store stays the only filesystem touchpoint. An absent roadmap is optional, but an
// existing unreadable roadmap is a contract issue, even when every feature is valid. A record whose
// feature.json exists but will not load is an invalid record, counted in the total, and never a
// directory the roadmap references in vain (#50327). `readAppVersion` is injected the same way: a
// completed record placed above the app's own version is a warning (version-ahead.ts). It never
// throws; an app that declares no version reads as null and is never judged.
export async function evaluateFeatureValidation(
	features: Feature[],
	readRoadmap: () => Promise<Roadmap>,
	readFailures: FeatureReadFailure[] = [],
	readAppVersion: () => Promise<null | string> = () => Promise.resolve(null),
): Promise<FeatureValidationResult> {
	const validatedAtMs = Date.now();
	const issues: FeatureValidationResult['issues'] = readFailures.map((failure) => ({
		id: failure.directory,
		message: `feature.json could not be loaded: ${failure.message.replace(/\s+/gu, ' ').trim()}`,
		path: `.aidd/features/${failure.directory}/feature.json`,
	}));
	const unreadable = new Set(readFailures.map((failure) => failure.directory));
	issues.push(...features.flatMap((feature) => validateFeatureContract(feature, validatedAtMs)));
	const collectionResult = validateFeatureCollection(features);
	issues.push(...collectionResult.issues);
	const warnings: NonNullable<FeatureValidationResult['warnings']> = [
		...collectionResult.warnings,
	];
	try {
		const roadmap = await readRoadmap();
		addRoadmapFindings(roadmap, features, unreadable, { issues, warnings });
		warnings.push(...placementWarnings(roadmap, features, await readAppVersion()));
	} catch (error) {
		if (!isMissingRoadmap(error)) {
			issues.push({
				id: 'roadmap.json',
				message: `roadmap.json could not be read: ${describeRoadmapError(error)}`,
				path: '.aidd/roadmap.json',
			});
		}
	}
	return {
		issues,
		total: features.length + readFailures.length,
		valid: issues.length === 0,
		...(warnings.length > 0 ? { warnings } : {}),
	};
}

/**
 * A warning for each completed record placed later than it can have shipped (version-ahead.ts).
 * @param roadmap The project's roadmap.
 * @param features Every loaded feature.
 * @param appVersion The app's declared version, or null.
 * @returns The warnings, one per misplaced record.
 */
function placementWarnings(
	roadmap: Roadmap,
	features: Feature[],
	appVersion: null | string,
): NonNullable<FeatureValidationResult['warnings']> {
	return findCompletedAheadOfAppVersion(roadmap, features, appVersion).map((entry) => ({
		id: entry.featureDirectory,
		message: describeCompletedAheadOfVersion(entry),
	}));
}

/**
 * The roadmap-assignment gate's issues and warnings, added to the result being built.
 * @param roadmap The project's roadmap.
 * @param features Every loaded feature.
 * @param unreadable Directories whose feature.json would not load: present, so never stale.
 * @param found The result's issues and warnings, added to in place.
 * @param found.issues The result's issues.
 * @param found.warnings The result's warnings.
 */
function addRoadmapFindings(
	roadmap: Roadmap,
	features: Feature[],
	unreadable: ReadonlySet<string>,
	found: {
		issues: FeatureValidationResult['issues'];
		warnings: NonNullable<FeatureValidationResult['warnings']>;
	},
): void {
	const gate = evaluateRoadmapCodingGate(roadmap, features);
	for (const featureDirectory of gate.unmappedFeatureDirectories) {
		found.issues.push({
			id: featureDirectory,
			message:
				'Feature must be assigned to a roadmap milestone while roadmap.json is present',
		});
	}
	for (const mapping of gate.invalidMappings) {
		found.issues.push({
			id: mapping.featureDirectory,
			message: `Feature roadmap milestone '${mapping.milestone}' is not defined in roadmap.json`,
		});
	}
	for (const featureDirectory of gate.staleRoadmapFeatureDirectories) {
		if (unreadable.has(featureDirectory)) continue;
		found.warnings.push({
			id: featureDirectory,
			message: 'roadmap.json references a feature directory that no longer exists',
		});
	}
	for (const name of Object.keys(roadmap.milestones)) {
		if (MILESTONE_NAME.test(name)) continue;
		found.warnings.push({
			id: name,
			message: `Milestone '${name}' is not named MVP, Deferred, vX.X or vX.X.X`,
			path: '.aidd/roadmap.json',
		});
	}
}
