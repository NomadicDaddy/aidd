import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

// npm's rules for a package name: at most 214 characters, lowercase, URL-safe, and not starting
// with a dot or an underscore. The scaffold's package.json carries no name, because one file
// cannot know every project's; the copy is named after the project's own folder instead.
const MAX_NAME_LENGTH = 214;
const FALLBACK_NAME = 'app';

export function packageNameFor(projectDir: string): string {
	const name = basename(resolve(projectDir))
		.toLowerCase()
		.replace(/[^a-z0-9._~-]+/g, '-')
		.replace(/^[._-]+/, '')
		.replace(/-+$/, '')
		.slice(0, MAX_NAME_LENGTH);
	return name === '' ? FALLBACK_NAME : name;
}

/**
 * Names the package.json the scaffold just copied into a fresh project, so the project's first
 * format check passes. Not printJson: prettier formats a file named package.json with its
 * json-stringify parser, which breaks every array as JSON.stringify does, so a short inline array
 * would fail the check. The scaffold's keys are already sorted, so only the top level needs it.
 * A manifest that already has a name is left alone.
 */
export async function nameScaffoldManifest(projectDir: string): Promise<void> {
	const path = join(projectDir, 'package.json');
	const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
	if (typeof manifest['name'] === 'string') return;
	const named: Record<string, unknown> = { ...manifest, name: packageNameFor(projectDir) };
	const sorted = Object.fromEntries(
		Object.keys(named)
			.sort()
			.map((key) => [key, named[key]]),
	);
	await writeFile(path, `${JSON.stringify(sorted, null, '\t')}\n`);
}
