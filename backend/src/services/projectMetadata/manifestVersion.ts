import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { readTextOrNull } from '../fsHelpers.ts';

/**
 * A project's version from its own manifest, for a project whose package.json declares none
 * (Phillip #54298: repose, a Rust app, read as "Not declared"). Only what the manifest states is
 * read; nothing is run and nothing is guessed. The first that declares one wins:
 *
 *   1. Cargo.toml: `package.version`, or the workspace's `workspace.package.version`, which members
 *      inherit with `version.workspace = true`.
 *   2. pyproject.toml: `project.version`, or Poetry's `tool.poetry.version`. A version listed in
 *      `project.dynamic` is computed at build time, so it counts as not declared.
 *   3. A PowerShell module manifest at the root (`*.psd1`, by name): its `ModuleVersion`.
 *   4. Gradle: `versionName` in app/build.gradle(.kts) or build.gradle(.kts).
 *
 * A manifest that cannot be read or parsed counts as declaring nothing; it never throws.
 * @param projectDir The project root.
 * @returns The declared version, or null when no manifest declares one.
 */
export async function readManifestVersion(projectDir: string): Promise<null | string> {
	for (const read of [cargoVersion, pyprojectVersion, psd1Version, gradleVersion]) {
		let version: null | string = null;
		try {
			version = await read(projectDir);
		} catch {
			// A candidate that fails in a way its reader did not foresee declares nothing.
		}
		if (version !== null) return version;
	}
	return null;
}

/**
 * A manifest's text, or null when it is missing or cannot be read. readTextOrNull returns null only
 * for a missing file and rethrows EACCES, EPERM or EISDIR; an optional manifest must never fail
 * the project's metadata, so here any failed read is treated as no manifest (Roger 5Q-2 #54464).
 * @param path The manifest's path.
 * @returns Its text, or null when it is missing or cannot be read.
 */
async function readOptional(path: string): Promise<null | string> {
	try {
		return await readTextOrNull(path);
	} catch {
		return null;
	}
}

function nonEmpty(value: unknown): null | string {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function field(table: unknown, ...path: string[]): unknown {
	let at: unknown = table;
	for (const key of path) {
		if (at === null || typeof at !== 'object') return undefined;
		at = (at as Record<string, unknown>)[key];
	}
	return at;
}

async function toml(path: string): Promise<null | Record<string, unknown>> {
	const text = await readOptional(path);
	if (text === null) return null;
	try {
		return Bun.TOML.parse(text) as Record<string, unknown>;
	} catch {
		return null;
	}
}

async function cargoVersion(projectDir: string): Promise<null | string> {
	const manifest = await toml(join(projectDir, 'Cargo.toml'));
	if (manifest === null) return null;
	return (
		nonEmpty(field(manifest, 'package', 'version')) ??
		nonEmpty(field(manifest, 'workspace', 'package', 'version'))
	);
}

async function pyprojectVersion(projectDir: string): Promise<null | string> {
	const manifest = await toml(join(projectDir, 'pyproject.toml'));
	if (manifest === null) return null;
	const dynamic = field(manifest, 'project', 'dynamic');
	const computed = Array.isArray(dynamic) && dynamic.includes('version');
	const declared = computed ? null : nonEmpty(field(manifest, 'project', 'version'));
	return declared ?? nonEmpty(field(manifest, 'tool', 'poetry', 'version'));
}

async function psd1Version(projectDir: string): Promise<null | string> {
	let names: string[];
	try {
		names = (await readdir(projectDir)).filter((name) => /\.psd1$/iu.test(name)).sort();
	} catch {
		return null;
	}
	for (const name of names) {
		const text = await readOptional(join(projectDir, name));
		const match =
			text === null ? null : /^\s*ModuleVersion\s*=\s*['"]([^'"\r\n]+)['"]/mu.exec(text);
		const version = nonEmpty(match?.[1]);
		if (version !== null) return version;
	}
	return null;
}

const GRADLE_FILES = [
	'app/build.gradle.kts',
	'app/build.gradle',
	'build.gradle.kts',
	'build.gradle',
];

async function gradleVersion(projectDir: string): Promise<null | string> {
	for (const file of GRADLE_FILES) {
		const text = await readOptional(join(projectDir, file));
		const match =
			text === null ? null : /^\s*versionName\s*=?\s*["']([^"'\r\n]+)["']/mu.exec(text);
		const version = nonEmpty(match?.[1]);
		if (version !== null) return version;
	}
	return null;
}
