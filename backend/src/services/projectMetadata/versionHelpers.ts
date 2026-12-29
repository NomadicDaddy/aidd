import type { Feature } from 'aidd-shared/metadata/features';
import type { DetectProjectStackOptions, ProjectStack } from 'aidd-shared/metadata/project-stack';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { readAppVersion } from 'aidd-shared/metadata/app-version';
import { isFeatureDeferred } from 'aidd-shared/metadata/features';
import { detectProjectStack } from 'aidd-shared/metadata/project-stack';
import { evaluateRoadmapCodingGate, orderedMilestoneNames } from 'aidd-shared/metadata/roadmap';
import { join } from 'node:path';

import type { ProjectRoadmapSummary } from '../../types.ts';

import { readJsonOrNull, readTextOrNull, statOrNull } from '../fsHelpers.ts';

interface PackageJson {
	spernakit_version?: unknown;
}

export async function gatherVersionInfo(
	projectDir: string,
	stackOptions: DetectProjectStackOptions = {},
): Promise<{
	appVersion: null | string;
	stack: ProjectStack;
	templateVersion: null | string;
}> {
	const pkg = await readJsonOrNull<PackageJson>(join(projectDir, 'package.json'));
	const stack = await detectProjectStack(projectDir, stackOptions);
	// One rule for the app's version, shared with check-features (aidd-shared/metadata/app-version).
	return {
		appVersion: await readAppVersion(projectDir),
		stack,
		templateVersion: packageTemplateVersion(pkg),
	};
}

/**
 * package.json's `spernakit_version`.
 * @param pkg - The parsed package.json, or null when there is none.
 * @returns The template version, or null.
 */
function packageTemplateVersion(pkg: null | PackageJson): null | string {
	return typeof pkg?.spernakit_version === 'string' ? pkg.spernakit_version : null;
}

export async function gatherSpecUpdatedAt(metadataDir: string): Promise<null | string> {
	const stats = await statOrNull(join(metadataDir, 'spec.md'));
	return stats ? stats.mtime.toISOString() : null;
}

/**
 * Resolve the "date added" for a project by reading the `.aidd/` directory's
 * birthtime. Falls back to mtime when birthtime is unavailable (some
 * filesystems do not support it).
 * @param projectDir The project root directory (parent of `.aidd/`).
 * @returns ISO timestamp string, or null if `.aidd/` does not exist.
 */
export async function gatherAddedAt(projectDir: string): Promise<null | string> {
	const stats = await statOrNull(join(projectDir, '.aidd'));
	if (!stats) return null;
	const time = stats.birthtime.getTime() || stats.mtime.getTime();
	return time ? new Date(time).toISOString() : null;
}

export async function gatherRoadmap(
	store: FileAiddStore,
	features?: Feature[],
): Promise<null | ProjectRoadmapSummary> {
	const [roadmapResult, resolvedFeatures] = await Promise.all([
		store.readRoadmap().then(
			(value) => ({ ok: true as const, value }),
			() => ({ ok: false as const }),
		),
		features !== undefined
			? Promise.resolve(features)
			: store.listFeatures({ includeAudit: true }),
	]);
	if (!roadmapResult.ok) return null;
	const roadmap = roadmapResult.value;
	const passesById = new Map<string, boolean>();
	const deferredIds = new Set<string>();
	for (const feature of resolvedFeatures) {
		passesById.set(feature.id, Boolean(feature.passes));
		if (isFeatureDeferred(feature)) deferredIds.add(feature.id);
	}
	// Priority order, not key order: the coding gate walks milestones by ascending priority, and a
	// summary that disagrees with it names the wrong current milestone. The two orders coincide today
	// only because serializeRoadmap sorts keys and the usual names happen to sort correctly — 'v10.0'
	// alongside 'v9.0' is enough to break that coincidence.
	const milestoneNames = orderedMilestoneNames(roadmap);
	const milestones: ProjectRoadmapSummary['milestones'] = {};
	let currentMilestone: null | string = null;
	for (const name of milestoneNames) {
		const members = Object.entries(roadmap.features)
			.filter(([, entry]) => entry.milestone === name)
			.map(([featureId]) => featureId);
		// Deferred records are out of the fraction, as they are out of the gate's reckoning: a
		// milestone whose only unfinished record is deferred reads as complete in both.
		const planned = members.filter((featureId) => !deferredIds.has(featureId));
		const completed = planned.filter((featureId) => passesById.get(featureId) === true).length;
		const total = planned.length;
		milestones[name] = { completed, deferred: members.length - total, total };
		if (currentMilestone === null && total > 0 && completed < total) {
			currentMilestone = name;
		}
	}
	if (currentMilestone === null && milestoneNames.length > 0) {
		currentMilestone = milestoneNames[milestoneNames.length - 1] ?? null;
	}
	const gate = evaluateRoadmapCodingGate(roadmap, resolvedFeatures);
	return {
		currentMilestone,
		invalidMappings: gate.invalidMappings,
		milestoneOrder: milestoneNames,
		milestones,
		unmappedFeatureDirectories: gate.unmappedFeatureDirectories,
	};
}

export async function countNumberedListItems(path: string): Promise<null | number> {
	const content = await readTextOrNull(path);
	if (content === null) return null;
	let count = 0;
	for (const line of content.split('\n')) {
		if (/^\s*\d+\./.test(line)) count++;
	}
	return count;
}

export async function countScreenMapRoutes(path: string): Promise<null | number> {
	const content = await readTextOrNull(path);
	if (content === null) return null;
	let count = 0;
	for (const line of content.split('\n')) {
		if (/^\|\s*`/.test(line)) count++;
	}
	return count;
}
