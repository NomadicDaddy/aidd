import type { ResolvedConfig } from 'aidd-shared/config';
import type { RunPlan } from 'aidd-shared/plan/types';

import { pathIsInside, physical } from 'aidd-shared/git/owned-git-file';
import { isPathAllowlisted } from 'aidd-shared/pipeline/writeAllowlist';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { StagedReferences } from './staged-references.ts';

import { pathExists } from './scaffoldFs.ts';
import { placeSharedCopies } from './shared-copies.ts';
import { messageOf, type SharedCopy } from './shared-copy-visibility.ts';

// The configured sharedDirs and sharedFiles a run copies into the project: which files they are and
// where each one goes. How a copy is placed, and when it isn't, is in shared-copies.ts.

export interface SharedInputs {
	sharedDirs?: ResolvedConfig['sharedDirs'];
	sharedFiles?: ResolvedConfig['sharedFiles'];
}

/**
 * Copies the configured shared files into the project. It runs after a fresh project's git init, so
 * that the copies are hidden in the repository the run commits into. A target aidd staged as a
 * skill reference for this run is left to staging.
 */
export async function copySharedInputs(
	plan: RunPlan,
	inputs: SharedInputs,
	staged?: StagedReferences,
): Promise<void> {
	const { projectDir, writeAllowlist } = plan;
	// The backend write guard only reverts what the agent writes, so these honor the allowlist.
	const allowsTarget = (target: string): boolean =>
		!staged?.targets.includes(target) &&
		(writeAllowlist === undefined || isPathAllowlisted(target, writeAllowlist));
	const copies = await collectInputs(plan, inputs);
	for (const path of copies.keys()) {
		if (!allowsTarget(path)) copies.delete(path);
	}
	await placeSharedCopies(projectDir, copies, allowsTarget);
}

async function collectInputs(
	{ projectDir, prompt }: RunPlan,
	inputs: SharedInputs,
): Promise<Map<string, SharedCopy>> {
	const copies = new Map<string, SharedCopy>();
	// Shared dirs always land at the project root; they are part of the root contract, and only the
	// fresh lane installs that.
	if (prompt.phase === 'initializer') {
		for (const dir of inputs.sharedDirs ?? []) {
			await collectDir(resolve(dir), projectDir, copies);
		}
	}
	for (const entry of inputs.sharedFiles ?? []) {
		const { source, target }: { source: string; target?: string | undefined } =
			typeof entry === 'string' ? { source: entry } : entry;
		await collectFile(resolve(source), target || basename(source), projectDir, copies);
	}
	return copies;
}

async function collectDir(
	source: string,
	projectDir: string,
	copies: Map<string, SharedCopy>,
): Promise<void> {
	if (!(await pathExists(source))) return;
	const name = basename(source);
	if (name === '' || pathIsInside(source, projectDir)) {
		console.warn(`Warning: skipped shared dir ${source}: it can't be copied into the project`);
		return;
	}
	try {
		for (const file of await filesBelow(source, [])) {
			await collectFile(file, join(name, relative(source, file)), projectDir, copies);
		}
	} catch (err) {
		console.warn(`Warning: failed to read shared dir ${source}: ${messageOf(err)}`);
	}
}

/** Every file below a directory, links followed; a link back to a parent and .git are left out. */
async function filesBelow(directory: string, parents: string[]): Promise<string[]> {
	const real = physical(directory);
	if (real === null || parents.includes(real)) return [];
	const files: string[] = [];
	for (const name of (await readdir(directory)).sort()) {
		if (name === '.git') continue;
		const path = join(directory, name);
		const entry = await stat(path);
		if (entry.isDirectory()) files.push(...(await filesBelow(path, [...parents, real])));
		else if (entry.isFile()) files.push(path);
	}
	return files;
}

async function collectFile(
	source: string,
	targetRel: string,
	projectDir: string,
	copies: Map<string, SharedCopy>,
): Promise<void> {
	if (!(await pathExists(source))) return;
	const target = resolve(projectDir, targetRel);
	// Containment: a target is only ever a relative path resolving to a strict child of the project
	// root. An absolute or `..`-traversing target would let a sharedFiles entry write outside it.
	if (
		isAbsolute(targetRel) ||
		!pathIsInside(projectDir, target) ||
		relative(projectDir, target) === ''
	) {
		console.warn(`Warning: skipped shared file target outside the project root: ${targetRel}`);
		return;
	}
	// A shared file configured at a project's own root is already in place.
	if (relative(source, target) === '') return;
	try {
		const { mode } = await stat(source);
		const bytes = await readFile(source);
		copies.set(relative(projectDir, target).split(sep).join('/'), {
			bytes,
			mode: mode & 0o777,
		});
	} catch (err) {
		console.warn(`Warning: failed to read shared file ${source}: ${messageOf(err)}`);
	}
}
