// Apply the planned updates: refuse on a collision, edit only the allowed specs, install, then
// re-read what resolved.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Candidate } from './classify.ts';

import { declaredSpec, readLockfile, resolvedVersion, type Runner } from './outdated.ts';

/**
 * The tracked or untracked paths git reports as changed, optionally limited to some paths.
 * @param run The command runner.
 * @param dir The project root.
 * @param paths Limit the check to these paths; every path when empty.
 * @returns The changed paths, repository-relative with forward slashes.
 */
export function changedPaths(run: Runner, dir: string, paths: string[] = []): string[] {
	const cmd = ['git', 'status', '--porcelain=v1', '--untracked-files=all'];
	const result = run(paths.length > 0 ? [...cmd, '--', ...paths] : cmd, dir);
	if (result.code !== 0) throw new Error(`git status failed in ${dir}: ${result.stderr.trim()}`);
	return result.stdout
		.split(/\r?\n/)
		.filter((line) => line.length > 3)
		.map((line) => line.slice(3).replace(/^"|"$/g, ''));
}

/**
 * The files an apply would write: each manifest it edits, and the lockfile.
 * @param updates The candidates being applied.
 * @returns Their paths, relative to the project root.
 */
export function writeSet(updates: Candidate[]): string[] {
	return [...new Set(updates.map((update) => update.manifestPath)), 'bun.lock'];
}

function escape(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function editManifest(text: string, updates: Candidate[], path: string): string {
	let next = text;
	for (const update of updates) {
		const pattern = new RegExp(
			`("${escape(update.name)}"\\s*:\\s*)"${escape(update.spec)}"`,
			'g',
		);
		const matches = next.match(pattern) ?? [];
		if (matches.length !== 1) {
			throw new Error(
				`${path}: expected one \`"${update.name}": "${update.spec}"\`, found ${matches.length}; nothing was written.`,
			);
		}
		next = next.replace(pattern, `$1"${update.newSpec ?? update.spec}"`);
	}
	return next;
}

/**
 * Write the new specs. Every manifest is edited in memory first, so an edit that can't be made
 * stops the apply before anything is written.
 * @param dir The project root.
 * @param updates The candidates being applied.
 * @returns The manifests written.
 */
export function writeSpecs(dir: string, updates: Candidate[]): string[] {
	const byManifest = new Map<string, Candidate[]>();
	for (const update of updates) {
		byManifest.set(update.manifestPath, [
			...(byManifest.get(update.manifestPath) ?? []),
			update,
		]);
	}
	const edited = [...byManifest].map(([path, list]) => {
		const text = readFileSync(join(dir, path), 'utf8');
		return { path, text: editManifest(text, list, path) };
	});
	for (const { path, text } of edited) writeFileSync(join(dir, path), text);
	return edited.map(({ path }) => path);
}

/** A package's resolution in one workspace. */
export interface Resolution {
	name: string;
	version: string | undefined;
	workspace: string;
}

/**
 * Snapshot every held package's resolution in each workspace that declares it.
 * @param dir The project root.
 * @param held The held package names.
 * @returns Their current resolutions.
 */
export function heldResolutions(dir: string, held: Iterable<string>): Resolution[] {
	const lock = readLockfile(dir);
	const names = [...held];
	return lock.workspaces.flatMap((workspace) =>
		names
			.filter((name) => declaredSpec(workspace.manifest, name) !== undefined)
			.map((name) => ({
				name,
				version: resolvedVersion(lock, workspace.name, name),
				workspace: workspace.name,
			})),
	);
}

/**
 * After install, check every bumped package resolved to its target and every held package kept
 * its resolution.
 * @param dir The project root.
 * @param updates The candidates applied.
 * @param heldBefore The held resolutions from before the install.
 * @returns One line per mismatch; empty when everything resolved as planned.
 */
export function verifyResolutions(
	dir: string,
	updates: Candidate[],
	heldBefore: Resolution[],
): string[] {
	const lock = readLockfile(dir);
	const mismatches: string[] = [];
	for (const update of updates) {
		const now = resolvedVersion(lock, update.workspace, update.name);
		if (now !== update.target) {
			mismatches.push(
				`${update.name} in ${update.workspace} resolved ${now ?? 'nothing'}, not ${update.target}`,
			);
		}
	}
	for (const held of heldBefore) {
		const now = resolvedVersion(lock, held.workspace, held.name);
		if (now !== held.version) {
			mismatches.push(
				`held ${held.name} in ${held.workspace} moved from ${held.version} to ${now ?? 'nothing'}`,
			);
		}
	}
	return mismatches;
}
