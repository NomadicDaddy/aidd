import { describe, expect, test } from 'bun:test';

import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { FRONTEND_BUILD_INPUTS } from '../../scripts/lib/smoke-cache/dependencies.ts';

// build:frontend is cached on the hash of FRONTEND_BUILD_INPUTS and is not keyed on the revision,
// so a file that shapes the bundle but is missing from the list can change while the cached PASS
// and the old frontend/dist stand. vite.config.ts imported releaseBuildPlugin.ts, which writes
// release-build.json's mode, and the list left it out (Roger #46979).

const ROOT = resolve(import.meta.dir, '..', '..');

/** Every repository file vite.config.ts reaches through relative imports, as root-relative paths. */
function viteConfigImportClosure(): string[] {
	const seen = new Set<string>();
	const pending = [join(ROOT, 'frontend', 'vite.config.ts')];
	while (pending.length > 0) {
		const file = pending.pop()!;
		const path = relative(ROOT, file).replaceAll('\\', '/');
		if (seen.has(path)) continue;
		seen.add(path);
		const source = readFileSync(file, 'utf8');
		for (const match of source.matchAll(
			/^(?:import|export)[^'"]*?from\s+'(\.{1,2}\/[^']+)'/gm,
		)) {
			pending.push(resolve(dirname(file), match[1]!));
		}
	}
	return [...seen].sort();
}

function coveredByBuildInputs(path: string): boolean {
	return FRONTEND_BUILD_INPUTS.some((pattern) => new Bun.Glob(pattern).match(path));
}

describe('the frontend build cache covers everything the Vite config loads', () => {
	test('the closure is what this test expects to walk', () => {
		const closure = viteConfigImportClosure();
		// A known positive: if the walk found nothing past the config, the coverage check is vacuous.
		expect(closure).toContain('frontend/releaseBuildPlugin.ts');
		expect(closure).toContain('scripts/lib/release-build.ts');
	});

	test('every file in the closure is a build:frontend input', () => {
		const uncovered = viteConfigImportClosure().filter((path) => !coveredByBuildInputs(path));
		expect(uncovered).toEqual([]);
	});
});
