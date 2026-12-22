import { describe, expect, test } from 'bun:test';

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

import { parseStepCache } from '../../scripts/smokestack/lib/smokestack/cache-config.ts';
import { collectInputs } from '../../scripts/smokestack/lib/smokestack/cache-inputs.ts';
import { qcStep, stepInputs } from '../_helpers/gate-config.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

// build:frontend is cached on the hash of its declared inputs and is not keyed on the revision,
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
	return stepInputs('build:frontend').some((pattern) => new Bun.Glob(pattern).match(path));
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

/** Every file under root's frontend/public, dot entries included, as Vite copies them. */
function publicFiles(root: string): string[] {
	const found = new Bun.Glob('frontend/public/**/*').scanSync({ cwd: root, dot: true });
	return [...found].map((path) => path.replaceAll('\\', '/')).sort();
}

/** The public files the gate would not hash for build:frontend, by the gate's own file walk. */
async function unhashedPublicFiles(root: string): Promise<string[]> {
	const cache = parseStepCache(qcStep('build:frontend').cache, 'build:frontend');
	if (cache.state !== 'cached') throw new Error('build:frontend is not a cached step');
	const hashed = new Set(await collectInputs(root, cache, new Map()));
	return publicFiles(root).filter((path) => !hashed.has(path));
}

// Vite copies frontend/public into the dist as it stands, so a change there alone must miss the
// cache too, or a cached PASS keeps the old theme-init.js and icons (Hugo #111951). A deleted file
// misses as well, because the cache keys on each input's path as well as its content. The gate's
// `**` skips dot entries, which a glob match would accept, so coverage is read from the gate's own
// walk: a future `.well-known/` fails here until an input names it (Morticia #112254, #112561).
describe('the frontend build cache covers the public folder the build copies', () => {
	test('the public folder has files to check', () => {
		// A known positive: theme-init.js runs on every page, so an empty scan is a broken walk.
		expect(publicFiles(ROOT)).toContain('frontend/public/theme-init.js');
	});

	test('every public file is a build:frontend input', async () => {
		expect(await unhashedPublicFiles(ROOT)).toEqual([]);
		// The gate's walk follows the imports of over a thousand files, about 2 s on a quiet machine.
	}, 30_000);

	test('a dot file or dot folder no input names is reported', async () => {
		const root = mkdtempSync(join(tmpdir(), 'aidd-public-inputs-'));
		try {
			const folder = join(root, 'frontend', 'public');
			mkdirSync(join(folder, '.well-known'), { recursive: true });
			writeFileSync(join(folder, 'theme-init.js'), '');
			writeFileSync(join(folder, '.nojekyll'), '');
			writeFileSync(join(folder, '.well-known', 'security.txt'), '');
			expect(await unhashedPublicFiles(root)).toEqual([
				'frontend/public/.nojekyll',
				'frontend/public/.well-known/security.txt',
			]);
		} finally {
			await removeTempTree(root);
		}
	});
});
