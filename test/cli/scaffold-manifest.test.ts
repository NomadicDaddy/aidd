import type { RunPlan } from 'aidd-shared/plan/types';

import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { scaffoldProjectAssets } from '../../cli/src/metadata/scaffold.ts';
import { packageNameFor } from '../../cli/src/metadata/scaffoldManifest.ts';
import { publishManifest, STAGE_PREFIX } from '../../cli/src/metadata/scaffoldRoot.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

const roots: string[] = [];

afterEach(async () => {
	const pending = roots.splice(0);
	for (let i = 0; i < pending.length; i++) await removeTempTree(pending[i] as string);
});

/** Manifest stages left in a project folder; publication must leave none. */
async function stagesIn(projectDir: string): Promise<string[]> {
	return (await readdir(projectDir)).filter((entry) => entry.startsWith(STAGE_PREFIX));
}

function initializerPlan(projectDir: string): RunPlan {
	return { projectDir, prompt: { phase: 'initializer' }, scope: {} } as RunPlan;
}

// The shape of the real scaffold manifest as prettier prints a package.json (its json-stringify
// parser breaks every array): sorted keys, private, 0.1.0 and no name.
const UNNAMED_SCAFFOLD = [
	'{',
	'\t"devDependencies": {',
	'\t\t"typescript": "6.0.3"',
	'\t},',
	'\t"private": true,',
	'\t"type": "module",',
	'\t"version": "0.1.0",',
	'\t"workspaces": [',
	'\t\t"frontend"',
	'\t]',
	'}',
	'',
].join('\n');

async function makeAiddRoot(root: string, manifest: string): Promise<string> {
	const aiddRoot = join(root, 'aidd');
	const scaffolding = join(aiddRoot, 'scaffolding');
	await mkdir(join(scaffolding, '.aidd'), { recursive: true });
	await writeFile(join(scaffolding, 'package.json'), manifest);
	await writeFile(join(scaffolding, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
	return aiddRoot;
}

describe('the scaffold names each fresh project after its folder', () => {
	test('folder names become npm-safe package names', () => {
		expect(packageNameFor('D:/applications/keep.md')).toBe('keep.md');
		expect(packageNameFor('/work/My Notes App')).toBe('my-notes-app');
		expect(packageNameFor('/work/_.hidden')).toBe('hidden');
		expect(packageNameFor('/work/Ünïcode!')).toBe('n-code');
		expect(packageNameFor('/work/___')).toBe('app');
		expect(packageNameFor(`/work/${'a'.repeat(300)}`)).toHaveLength(214);
	});

	test('npm-rejected characters and reserved names never reach a new package', () => {
		expect(packageNameFor('/work/my~app')).toBe('my-app');
		expect(packageNameFor("/work/Bob's (Notes)!")).toBe('bob-s-notes');
		expect(packageNameFor('/work/favicon.ico')).toBe('favicon.ico-app');
		expect(packageNameFor('/work/node_modules')).toBe('node_modules-app');
		expect(packageNameFor('/work/HTTP')).toBe('http-app');
		expect(packageNameFor('/work/fs')).toBe('fs-app');
		// Cut to the limit, the name never ends on the separator the cut left behind.
		expect(packageNameFor(`/work/${'a'.repeat(213)} b`)).toBe('a'.repeat(213));
	});

	test('a fresh project gets a named, sorted manifest that keeps 0.1.0 and private', async () => {
		const root = await testTempDir('aidd-scaffold-manifest-');
		roots.push(root);
		const aiddRoot = await makeAiddRoot(root, UNNAMED_SCAFFOLD);
		const projectDir = join(root, 'Keep Notes');

		await scaffoldProjectAssets(initializerPlan(projectDir), aiddRoot);

		// Exactly what prettier leaves a package.json as: the array stays broken.
		const written = await readFile(join(projectDir, 'package.json'), 'utf8');
		expect(written).toBe(
			[
				'{',
				'\t"devDependencies": {',
				'\t\t"typescript": "6.0.3"',
				'\t},',
				'\t"name": "keep-notes",',
				'\t"private": true,',
				'\t"type": "module",',
				'\t"version": "0.1.0",',
				'\t"workspaces": [',
				'\t\t"frontend"',
				'\t]',
				'}',
				'',
			].join('\n'),
		);
	});

	test('a scaffold manifest that already carries a name is copied unchanged', async () => {
		const root = await testTempDir('aidd-scaffold-manifest-');
		roots.push(root);
		const named = '{"name":"scaffold"}\n';
		const aiddRoot = await makeAiddRoot(root, named);
		const projectDir = join(root, 'fresh-app');

		await scaffoldProjectAssets(initializerPlan(projectDir), aiddRoot);

		expect(await readFile(join(projectDir, 'package.json'), 'utf8')).toBe(named);
	});

	test('a copy that fails part way leaves no manifest, and the retry completes it', async () => {
		const root = await testTempDir('aidd-scaffold-retry-');
		roots.push(root);
		const aiddRoot = await makeAiddRoot(root, UNNAMED_SCAFFOLD);
		const scripts = join(aiddRoot, 'scaffolding', 'scripts');
		await mkdir(scripts, { recursive: true });
		await writeFile(join(scripts, 'require-bun.ts'), '// guard\n');
		await writeFile(join(scripts, 'zzz-late.ts'), '// late\n');
		// A link to nothing, between the two files: the dereferencing copy of scripts/ fails on it
		// after require-bun.ts and before zzz-late.ts.
		const broken = join(scripts, 'zz-broken');
		await symlink(join(root, 'missing'), broken, 'junction');
		const projectDir = join(root, 'Keep Notes');
		const projectScripts = join(projectDir, 'scripts');

		await expect(
			scaffoldProjectAssets(initializerPlan(projectDir), aiddRoot),
		).rejects.toThrow();
		// The run failed with scripts/ half copied, and left no manifest to mark it finished.
		expect(existsSync(join(projectScripts, 'require-bun.ts'))).toBe(true);
		expect(existsSync(join(projectScripts, 'zzz-late.ts'))).toBe(false);
		expect(existsSync(join(projectDir, 'package.json'))).toBe(false);
		expect(await stagesIn(projectDir)).toEqual([]);

		// Only the broken source is repaired; the half-copied destination is left as it is, apart
		// from an edit the project made meanwhile, which the retry must keep.
		await removeTempTree(broken);
		await writeFile(join(projectScripts, 'require-bun.ts'), '// edited by the project\n');
		await scaffoldProjectAssets(initializerPlan(projectDir), aiddRoot);

		expect(await readFile(join(projectScripts, 'zzz-late.ts'), 'utf8')).toBe('// late\n');
		expect(await readFile(join(projectScripts, 'require-bun.ts'), 'utf8')).toBe(
			'// edited by the project\n',
		);
		expect(await readFile(join(projectDir, 'package.json'), 'utf8')).toContain(
			'"name": "keep-notes"',
		);
		expect(await stagesIn(projectDir)).toEqual([]);
	});

	test('a manifest that appears before publication survives it, and no stage is left', async () => {
		const projectDir = await testTempDir('aidd-scaffold-publish-');
		roots.push(projectDir);
		const competing = '{"name":"theirs"}\n';
		await writeFile(join(projectDir, 'package.json'), competing);

		// The original EEXIST, not a reworded refusal: a package.json already there keeps its handling.
		await expect(publishManifest(projectDir, '{"name":"ours"}\n')).rejects.toMatchObject({
			code: 'EEXIST',
		});

		expect(await readFile(join(projectDir, 'package.json'), 'utf8')).toBe(competing);
		expect(await stagesIn(projectDir)).toEqual([]);
	});

	test('a publication into an empty folder writes the whole manifest', async () => {
		const projectDir = await testTempDir('aidd-scaffold-publish-');
		roots.push(projectDir);

		await publishManifest(projectDir, '{"name":"ours"}\n');

		expect(await readFile(join(projectDir, 'package.json'), 'utf8')).toBe('{"name":"ours"}\n');
		expect(await stagesIn(projectDir)).toEqual([]);
	});
});

describe('the scaffold copy leaves aidd-installed dependencies behind', () => {
	test('a fresh project gets the starter frontend sources and no node_modules', async () => {
		const root = await testTempDir('aidd-scaffold-frontend-');
		roots.push(root);
		const aiddRoot = await makeAiddRoot(root, UNNAMED_SCAFFOLD);
		const frontend = join(aiddRoot, 'scaffolding', 'frontend');
		await mkdir(join(frontend, 'src'), { recursive: true });
		await writeFile(join(frontend, 'src', 'App.tsx'), 'export function App() {}\n');
		await writeFile(join(frontend, 'package.json'), '{"name":"frontend"}\n');
		// What aidd's own install leaves: a real package folder and a link into its store.
		await mkdir(join(frontend, 'node_modules', 'react'), { recursive: true });
		await writeFile(join(frontend, 'node_modules', 'react', 'index.js'), '');
		const store = join(root, 'store', 'vite');
		await mkdir(store, { recursive: true });
		await writeFile(join(store, 'index.js'), '');
		await symlink(store, join(frontend, 'node_modules', 'vite'), 'junction');
		const projectDir = join(root, 'fresh-app');

		await scaffoldProjectAssets(initializerPlan(projectDir), aiddRoot);

		expect(await readFile(join(projectDir, 'frontend', 'src', 'App.tsx'), 'utf8')).toBe(
			'export function App() {}\n',
		);
		expect(existsSync(join(projectDir, 'frontend', 'package.json'))).toBe(true);
		expect(existsSync(join(projectDir, 'frontend', 'node_modules'))).toBe(false);
	});
});
