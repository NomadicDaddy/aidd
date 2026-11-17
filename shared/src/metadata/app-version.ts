import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readManifestVersion } from './manifest-version.ts';

/**
 * A project's own version: package.json's non-empty `version` first, and for a project without one
 * (Rust, Python, PowerShell, Gradle) the version its own manifest declares (manifest-version.ts).
 * The project panel and check-features both read it here, so they never disagree about it. Nothing
 * is run and nothing is guessed; a package.json that cannot be read or parsed declares nothing.
 * @param projectDir The project root.
 * @returns The declared version, or null when the project declares none.
 */
export async function readAppVersion(projectDir: string): Promise<null | string> {
	return (await packageJsonVersion(projectDir)) ?? (await readManifestVersion(projectDir));
}

async function packageJsonVersion(projectDir: string): Promise<null | string> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'));
	} catch {
		return null;
	}
	const version =
		parsed !== null && typeof parsed === 'object'
			? (parsed as { version?: unknown }).version
			: undefined;
	return typeof version === 'string' && version.trim() !== '' ? version : null;
}
