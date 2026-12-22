import { describe, expect, test } from 'bun:test';

import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';

// The browser bundle has no use for zod, but one runtime import of a shared module that loads the
// record schemas brings all of it in. That put the bundle about 35 KB over its size budget
// (215eb03c), and only the full gate noticed. This follows the frontend's runtime imports instead,
// so it names the chain. Lazy pages count, because their chunks ship too.

const ROOT = resolve(import.meta.dir, '..', '..');
const ENTRY = join(ROOT, 'frontend', 'src', 'main.tsx');
const SHARED_EXPORTS = readSharedExports();

function readSharedExports(): Record<string, string> {
	const manifest = JSON.parse(readFileSync(join(ROOT, 'shared', 'package.json'), 'utf8')) as {
		exports: Record<string, string>;
	};
	return manifest.exports;
}

/** The repository file a specifier names, or undefined for a package or an asset. */
function resolveImport(from: string, specifier: string): string | undefined {
	let path: string | undefined;
	if (specifier.startsWith('.')) {
		path = resolve(dirname(from), specifier);
	} else if (specifier === 'aidd-shared' || specifier.startsWith('aidd-shared/')) {
		const subpath = specifier.slice('aidd-shared/'.length);
		const target = SHARED_EXPORTS[subpath === '' ? '.' : `./${subpath}`];
		path = join(ROOT, 'shared', target ?? `src/${subpath}.ts`);
	}
	if (path === undefined || !['.ts', '.tsx'].includes(extname(path))) return undefined;
	if (!existsSync(path)) throw new Error(`${from} imports ${specifier}, which has no file`);
	return path;
}

/** Every runtime import chain from an entry to a package, as root-relative paths. */
function chainsTo(entry: string, packageName: string): string[] {
	const importedBy = new Map<string, string | undefined>([[entry, undefined]]);
	const chains: string[] = [];
	for (const file of importedBy.keys()) {
		// scanImports leaves out type-only imports, which the build erases too. It reads classic JSX,
		// because Bun reports the automatic runtime's key-after-spread warning as an error here.
		const imports = new Bun.Transpiler({
			loader: extname(file) === '.tsx' ? 'tsx' : 'ts',
			tsconfig: { compilerOptions: { jsx: 'react' } },
		}).scanImports(readFileSync(file, 'utf8'));
		for (const { path: specifier } of imports) {
			if (specifier === packageName || specifier.startsWith(`${packageName}/`)) {
				chains.push(chainOf(file, importedBy));
				continue;
			}
			const target = resolveImport(file, specifier);
			if (target !== undefined && !importedBy.has(target)) importedBy.set(target, file);
		}
	}
	return chains;
}

function chainOf(file: string, importedBy: Map<string, string | undefined>): string {
	const chain: string[] = [];
	for (let at: string | undefined = file; at !== undefined; at = importedBy.get(at)) {
		chain.unshift(relative(ROOT, at).replaceAll('\\', '/'));
	}
	return chain.join(' > ');
}

// The first read of the frontend's files in a fresh checkout took 11.5 s, past Bun's 5 s default
// (Morticia #113053). Once they have been read, both tests finish in under a second.
const WALK_TIMEOUT_MS = 30_000;

describe('the browser bundle leaves zod out', () => {
	test(
		'the walk reaches lazy pages and shared modules, and finds a package they import',
		() => {
			// A known positive, so an empty result below can't come from a walk that stopped early.
			expect(chainsTo(ENTRY, 'sonner').length).toBeGreaterThan(0);
			const contexts = join(ROOT, 'shared/src/metadata/features/status-context.ts');
			expect(chainsTo(contexts, 'zod')).toEqual([
				'shared/src/metadata/features/status-context.ts > shared/src/metadata/features/types.ts',
			]);
		},
		WALK_TIMEOUT_MS,
	);

	test(
		'no runtime import from the frontend reaches zod',
		() => {
			expect(chainsTo(ENTRY, 'zod')).toEqual([]);
		},
		WALK_TIMEOUT_MS,
	);
});
