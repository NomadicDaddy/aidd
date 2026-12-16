// Apply the planned updates: refuse on a collision, edit only the allowed specs, install, then
// re-read what resolved.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Candidate } from './classify.ts';
import type { Hold } from './holds.ts';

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

/** A held package's resolution in one workspace, and the version it must stay at. */
export interface Resolution {
	/** The configured hold's version, or for a --skip hold the version resolved before the run. */
	heldAt: string | undefined;
	name: string;
	version: string | undefined;
	workspace: string;
}

/**
 * Snapshot every held package's resolution in each workspace that declares it.
 * @param dir The project root.
 * @param holds The run's holds.
 * @returns Their current resolutions, each with the version it is held at.
 */
export function heldResolutions(dir: string, holds: Map<string, Hold>): Resolution[] {
	const lock = readLockfile(dir);
	return lock.workspaces.flatMap((workspace) =>
		[...holds]
			.filter(([name]) => declaredSpec(workspace.manifest, name) !== undefined)
			.map(([name, hold]) => {
				const version = resolvedVersion(lock, workspace.name, name);
				return {
					heldAt: hold.version ?? version,
					name,
					version,
					workspace: workspace.name,
				};
			}),
	);
}

/**
 * Held packages that don't resolve the version they are held at, such as a TypeScript hold at
 * 6.0.3 in a project that already resolves 7.x. An apply refuses while any is listed.
 * @param resolutions The held resolutions.
 * @returns One line per mismatch.
 */
export function holdMismatches(resolutions: Resolution[]): string[] {
	return resolutions
		.filter((held) => held.version !== held.heldAt)
		.map(
			(held) =>
				`${held.name} in ${held.workspace} is held at ${held.heldAt} but resolves ${held.version ?? 'nothing'}`,
		);
}

/**
 * After install, check every bumped package resolved to its target and every held package still
 * resolves the version it is held at.
 * @param dir The project root.
 * @param updates The candidates applied.
 * @param held The held resolutions from before the install.
 * @returns One line per mismatch; empty when everything resolved as planned.
 */
export function verifyResolutions(dir: string, updates: Candidate[], held: Resolution[]): string[] {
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
	for (const entry of held) {
		const now = resolvedVersion(lock, entry.workspace, entry.name);
		if (now !== entry.heldAt) {
			mismatches.push(
				`held ${entry.name} in ${entry.workspace} moved from ${entry.heldAt} to ${now ?? 'nothing'}`,
			);
		}
	}
	return mismatches;
}

/**
 * The paths staged in the index. Anything staged means the tree was not clean before the apply.
 * @param run The command runner.
 * @param dir The project root.
 * @returns The staged paths.
 */
export function stagedPaths(run: Runner, dir: string): string[] {
	const result = run(['git', 'diff', '--cached', '--name-only'], dir);
	if (result.code !== 0)
		throw new Error(`git diff --cached failed in ${dir}: ${result.stderr.trim()}`);
	return result.stdout.split(/\r?\n/).filter((line) => line !== '');
}

/**
 * Record the exact bytes of the files about to be committed, once they have been verified.
 * @param dir The project root.
 * @param files The files, relative to the root.
 * @returns Each file's contents.
 */
export function snapshotFiles(dir: string, files: string[]): Map<string, string> {
	return new Map(files.map((file) => [file, readFileSync(join(dir, file), 'utf8')]));
}

/**
 * The files whose bytes changed since they were snapshotted, so a check that rewrites a verified
 * manifest or lockfile can't have its rewrite committed.
 * @param dir The project root.
 * @param snapshot The verified contents.
 * @returns The files that changed.
 */
export function changedSince(dir: string, snapshot: Map<string, string>): string[] {
	return [...snapshot]
		.filter(([file, text]) => readFileSync(join(dir, file), 'utf8') !== text)
		.map(([file]) => file);
}
