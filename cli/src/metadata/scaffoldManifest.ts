import { readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { basename, resolve } from 'node:path';

// npm's rules for a new package's name: at most 214 characters, lowercase, URL-safe with none of
// ~'!()*, not starting with a dot or an underscore, and neither a reserved name nor a Node core
// module's. The scaffold's package.json carries no name, because one file cannot know every
// project's; the copy is named after the project's own folder instead.
const MAX_NAME_LENGTH = 214;
const FALLBACK_NAME = 'app';
const RESERVED_SUFFIX = '-app';
const RESERVED_NAMES = new Set(['favicon.ico', 'node_modules', ...builtinModules]);

export function packageNameFor(projectDir: string): string {
	const name = basename(resolve(projectDir))
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, '-')
		.replace(/^[._-]+/, '')
		.slice(0, MAX_NAME_LENGTH)
		.replace(/-+$/, '');
	if (name === '') return FALLBACK_NAME;
	if (!RESERVED_NAMES.has(name)) return name;
	// A reserved word keeps the folder's identity with a suffix. No reserved name is anywhere near
	// the length limit, so the suffix always fits.
	return `${name}${RESERVED_SUFFIX}`;
}

/**
 * The scaffold's package.json named for a fresh project, as the bytes to write. Not printJson:
 * prettier formats a file named package.json with its json-stringify parser, which breaks every
 * array as JSON.stringify does, so a short inline array would fail the project's first format
 * check. The scaffold's keys are already sorted, so only the top level needs it. A manifest that
 * already has a name is returned unchanged.
 */
export async function namedScaffoldManifest(
	sourcePath: string,
	projectDir: string,
): Promise<string> {
	const text = await readFile(sourcePath, 'utf8');
	const manifest = JSON.parse(text) as Record<string, unknown>;
	if (typeof manifest['name'] === 'string') return text;
	const named: Record<string, unknown> = { ...manifest, name: packageNameFor(projectDir) };
	const sorted = Object.fromEntries(
		Object.keys(named)
			.sort()
			.map((key) => [key, named[key]]),
	);
	return `${JSON.stringify(sorted, null, '\t')}\n`;
}
