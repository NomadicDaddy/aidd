import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { currentRevision } from './check-bundle-analysis.ts';
import {
	clearSmokeCacheEvaluationContext as clearDependencyEvaluationContext,
	collectDependencies,
	createSmokeCacheEvaluationContext as createDependencyEvaluationContext,
	type SmokeCacheEvaluationContext as DependencyEvaluationContext,
	hashDependencies,
	hashStepDependencies,
} from './lib/smoke-cache/collect.ts';
import { readTestCoverageFiles } from './lib/smoke-cache/coverage.ts';
import {
	isCacheableStep,
	isGeneratedOutputStep,
	REVISION_KEYED_STEPS,
	SMOKE_CACHE_RELATIVE_PATH,
	STEP_DEPENDENCIES,
	TEST_STEP_NAME,
} from './lib/smoke-cache/dependencies.ts';
import { stepOutputsExist } from './lib/smoke-cache/outputs.ts';

export type SmokeStepResult = 'fail' | 'pass';

export interface SmokeCacheEntry {
	coveredFiles?: string[];
	dependencyHash: string;
	durationMs: number;
	recordedAt: string;
	result: SmokeStepResult;
}

export interface SmokeCacheFile {
	steps: Record<string, SmokeCacheEntry>;
	updatedAt: string;
	version: 1;
}

export interface SmokeCacheStatusEntry {
	cacheable: boolean;
	dependencyCount: number;
	dependencyHash: string;
	durationMs: null | number;
	recordedAt: null | string;
	result: null | SmokeStepResult;
	step: string;
	valid: boolean;
}

export interface SmokeCacheEvaluationContext {
	cache: null | Promise<SmokeCacheFile>;
	dependencies: DependencyEvaluationContext;
}

export function createSmokeCacheEvaluationContext(): SmokeCacheEvaluationContext {
	return {
		cache: null,
		dependencies: createDependencyEvaluationContext(),
	};
}

export function clearSmokeCacheEvaluationContext(context: SmokeCacheEvaluationContext): void {
	// The cache file is rewritten after every executed step, so the snapshot must be dropped with
	// the file reads. Keeping it would leave the shared reads honest only by the accident that no
	// step is asked about twice.
	context.cache = null;
	clearDependencyEvaluationContext(context.dependencies);
}

function cachePath(projectRoot: string): string {
	return join(projectRoot, SMOKE_CACHE_RELATIVE_PATH);
}

function hasTestCoverageEntry(entry: SmokeCacheEntry): boolean {
	return Array.isArray(entry.coveredFiles);
}

async function collectCacheDependencies(
	projectRoot: string,
	step: string,
	entry: null | SmokeCacheEntry,
	coveredFiles?: string[],
	context?: SmokeCacheEvaluationContext,
): Promise<string[]> {
	const baseDependencies = await collectDependencies(projectRoot, step, context?.dependencies);
	const testCoveredFiles =
		step === TEST_STEP_NAME ? (coveredFiles ?? entry?.coveredFiles ?? []) : [];
	return [...new Set([...baseDependencies, ...testCoveredFiles])].sort();
}

/**
 * A step's cache key: its dependency hash, prefixed with the Bun that ran it. A pass recorded
 * under one runtime says nothing about another, and without the prefix a gate run on a candidate
 * Bun read every unchanged step as already passing on it (Bun 1.4.3 review, room #8215).
 *
 * A revision-keyed step also carries the commit, read through the same `currentRevision` its check
 * uses so the AIDD_BUILD_REVISION override cannot make the key and the check disagree.
 */
async function hashCacheDependencies(
	projectRoot: string,
	step: string,
	entry: null | SmokeCacheEntry,
	coveredFiles?: string[],
	context?: SmokeCacheEvaluationContext,
): Promise<null | string> {
	if (step === TEST_STEP_NAME && entry !== null && !hasTestCoverageEntry(entry)) {
		return null;
	}

	const hash =
		step !== TEST_STEP_NAME && coveredFiles === undefined
			? await hashStepDependencies(projectRoot, step, context?.dependencies)
			: await hashDependencies(
					projectRoot,
					await collectCacheDependencies(projectRoot, step, entry, coveredFiles, context),
					isGeneratedOutputStep(step),
					context?.dependencies,
					step === 'check:docs',
				);
	if (hash === null) return null;
	const key = `bun@${Bun.version}:${hash}`;
	if (!REVISION_KEYED_STEPS.has(step)) return key;
	return `${key}:rev@${currentRevision(projectRoot) ?? 'unknown'}`;
}

async function readCache(projectRoot: string): Promise<SmokeCacheFile> {
	try {
		const raw = await readFile(cachePath(projectRoot), 'utf8');
		const parsed = JSON.parse(raw) as Partial<SmokeCacheFile>;
		return {
			steps: parsed.steps ?? {},
			updatedAt:
				typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
			version: 1,
		};
	} catch (err) {
		// A torn file (a run killed mid-write before writes were atomic, or a hand edit) is a cache
		// miss, not a fatal: the steps simply run, and the next write replaces it whole.
		const unreadable =
			err instanceof SyntaxError ||
			(err instanceof Error && 'code' in err && err.code === 'ENOENT');
		if (unreadable) {
			return {
				steps: {},
				updatedAt: new Date(0).toISOString(),
				version: 1,
			};
		}
		throw err;
	}
}

async function readEvaluationCache(
	projectRoot: string,
	context?: SmokeCacheEvaluationContext,
): Promise<SmokeCacheFile> {
	if (context === undefined) return await readCache(projectRoot);
	context.cache ??= readCache(projectRoot);
	return await context.cache;
}

async function writeCache(projectRoot: string, cache: SmokeCacheFile): Promise<void> {
	const outputPath = cachePath(projectRoot);
	await mkdir(dirname(outputPath), { recursive: true });
	// Write beside the cache and rename over it, so a run killed mid-write leaves the old file.
	const tempPath = `${outputPath}.${process.pid}.tmp`;
	await writeFile(tempPath, `${JSON.stringify(cache, null, '\t')}\n`, 'utf8');
	await rename(tempPath, outputPath);
}

export async function canSkipStep(
	projectRoot: string,
	step: string,
	force = false,
	context?: SmokeCacheEvaluationContext,
): Promise<boolean> {
	if (force) return false;
	if (!isCacheableStep(step)) return false;

	const cache = await readEvaluationCache(projectRoot, context);
	const entry = cache.steps[step];
	if (!entry || entry.result !== 'pass') return false;

	// Cheap existence check before the expensive re-hash: unchanged inputs do not justify a skip
	// when the artifact the step was supposed to emit is gone.
	if (!(await stepOutputsExist(projectRoot, step))) return false;

	return (
		entry.dependencyHash ===
		(await hashCacheDependencies(projectRoot, step, entry, undefined, context))
	);
}

export async function getSmokeCacheStatus(
	projectRoot: string,
	steps = Object.keys(STEP_DEPENDENCIES),
	context = createSmokeCacheEvaluationContext(),
): Promise<SmokeCacheStatusEntry[]> {
	const cache = await readEvaluationCache(projectRoot, context);
	const entries: SmokeCacheStatusEntry[] = [];

	for (const step of steps) {
		const entry = cache.steps[step] ?? null;
		const dependencies = await collectCacheDependencies(
			projectRoot,
			step,
			entry,
			undefined,
			context,
		);
		const dependencyHash = await hashCacheDependencies(
			projectRoot,
			step,
			entry,
			undefined,
			context,
		);
		const outputsPresent = await stepOutputsExist(projectRoot, step);
		entries.push({
			cacheable: isCacheableStep(step),
			dependencyCount: dependencies.length,
			dependencyHash: dependencyHash ?? '',
			durationMs: entry?.durationMs ?? null,
			recordedAt: entry?.recordedAt ?? null,
			result: entry?.result ?? null,
			step,
			valid:
				isCacheableStep(step) &&
				entry?.result === 'pass' &&
				outputsPresent &&
				dependencyHash !== null &&
				entry.dependencyHash === dependencyHash,
		});
	}

	return entries;
}

/** `published` records the exact key a guarded run compared, rather than hashing a third time. */
export async function recordStepResult(
	projectRoot: string,
	step: string,
	result: SmokeStepResult,
	durationMs: number,
	published?: { coveredFiles?: string[]; dependencyHash: string },
): Promise<void> {
	if (!isCacheableStep(step)) return;

	const cache = await readCache(projectRoot);
	const now = new Date().toISOString();
	const coveredFiles = published
		? published.coveredFiles
		: step === TEST_STEP_NAME && result === 'pass'
			? await readTestCoverageFiles(projectRoot)
			: undefined;
	const dependencyHash =
		published?.dependencyHash ??
		(await hashCacheDependencies(projectRoot, step, null, coveredFiles));
	if (dependencyHash === null) {
		throw new Error(`Cannot cache ${step}; one or more dependency files are missing.`);
	}

	cache.steps[step] = {
		...(coveredFiles === undefined ? {} : { coveredFiles }),
		dependencyHash,
		durationMs,
		recordedAt: now,
		result,
	};
	cache.updatedAt = now;

	await writeCache(projectRoot, cache);
}

export async function recordStepSuccess(
	projectRoot: string,
	step: string,
	durationMs: number,
): Promise<void> {
	await recordStepResult(projectRoot, step, 'pass', durationMs);
}

// A step's key from a fresh enumeration of its declared dependencies (and the test step's covered
// files, once read), or null; guarded-step.ts compares it before and after the step runs.
export async function snapshotStepInputs(
	root: string,
	step: string,
	covered?: string[],
): Promise<null | string> {
	if (!isCacheableStep(step)) return null;
	const fresh = createSmokeCacheEvaluationContext();
	return await hashCacheDependencies(root, step, null, covered, fresh);
}

export function getSmokeCachePath(projectRoot: string): string {
	return cachePath(projectRoot);
}
