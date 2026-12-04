import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { pathExists } from './scaffoldFs.ts';
import { nameScaffoldManifest } from './scaffoldManifest.ts';

const rootScaffoldFiles = [
	'.editorconfig',
	'.gitattributes',
	'.gitignore',
	'.prettierignore',
	'.prettierrc',
	'eslint.config.js',
	'package.json',
	'tsconfig.json',
];

// Hooks are deliberately NOT scaffolded here. They are installed by ensureHistoryGuard
// (shared/src/metadata/history-guard.ts), which copies them from scripts/smokestack/hooks AND wires
// core.hooksPath + the index exec bit — none of which a file copy can do. Scaffolding the files
// alone would produce a project that carries a guard git never runs.
// scripts/ carries require-bun.ts, the preinstall guard package.json points at. It has to be
// scaffolded as a dir because the guard lives one level down.
const rootScaffoldDirs = ['frontend', 'scripts'];

// project.md is scaffolded per-lane. Fresh projects keep the spernakit-like stack directive;
// ingest lanes get the stack-neutral source file and defer to their inferred profile.
const PROJECT_MD = 'project.md';
const FRESH_LANE_PROJECT_MD =
	'Even if not a registered/true spernakit app, all architecture, tech stack, style, and tooling should be spernakit-like unless otherwise necessary and user approved.\n';

export async function copyScaffoldFiles(
	rootDir: string,
	projectDir: string,
	aiddDir: string,
	allowsTarget: (relativeTarget: string) => boolean,
	isInitializer: boolean,
): Promise<void> {
	const source = join(rootDir, 'scaffolding');
	if (!(await pathExists(source))) return;

	// A project that already has a root package.json owns its root contract. Copying aidd's files
	// in wherever one is missing leaves a Spernakit-derived app, which deliberately has no root
	// tsconfig.json, with a stray one after every initializer run. Checked before anything is
	// copied, so a fresh project, which gets its package.json from this same scaffold, is unaffected.
	const ownsRootContract = await pathExists(join(projectDir, 'package.json'));
	await mkdir(projectDir, { recursive: true });
	if (isInitializer && !ownsRootContract) {
		await copyMissingEntries(source, projectDir, rootScaffoldFiles.filter(allowsTarget));
		await copyMissingDirEntries(source, projectDir, rootScaffoldDirs.filter(allowsTarget));
		// ownsRootContract was false, so a package.json here now is the scaffold's own fresh copy.
		if (await pathExists(join(projectDir, 'package.json'))) {
			await nameScaffoldManifest(projectDir);
		}
	}

	const metadataScaffold = join(source, '.aidd');
	if (!(await pathExists(metadataScaffold))) return;

	await mkdir(aiddDir, { recursive: true });
	const entries = (await readdir(metadataScaffold)).filter((entry) => entry !== PROJECT_MD);
	await copyMissingEntries(metadataScaffold, aiddDir, entries);
	await installProjectMd(metadataScaffold, aiddDir, isInitializer);
}

async function installProjectMd(
	metadataScaffold: string,
	aiddDir: string,
	isInitializer: boolean,
): Promise<void> {
	const target = join(aiddDir, PROJECT_MD);
	if (await pathExists(target)) return;
	if (isInitializer) {
		await writeFile(target, FRESH_LANE_PROJECT_MD);
		return;
	}
	const source = join(metadataScaffold, PROJECT_MD);
	if (!(await pathExists(source))) return;
	// Written, not copied: a copy keeps the template's old mtime, and check-artifacts then reports a
	// file created moments ago as stale.
	await writeFile(target, await readFile(source));
}

async function copyMissingEntries(
	sourceDir: string,
	targetDir: string,
	entries: string[],
): Promise<void> {
	for (const entry of entries) {
		const source = join(sourceDir, entry);
		if (!(await pathExists(source))) continue;
		const target = join(targetDir, entry);
		if (await pathExists(target)) continue;
		await cp(source, target, { dereference: true, recursive: true });
	}
}

async function copyMissingDirEntries(
	sourceDir: string,
	targetDir: string,
	dirs: string[],
): Promise<void> {
	for (const dir of dirs) {
		const source = join(sourceDir, dir);
		if (!(await pathExists(source))) continue;
		const target = join(targetDir, dir);
		if (await pathExists(target)) continue;
		await cp(source, target, {
			dereference: true,
			filter: isScaffoldSource,
			recursive: true,
		});
	}
}

/**
 * scaffolding/frontend is an aidd workspace, so aidd's own install gives it a node_modules of
 * dependency links. A fresh project installs its own; copying aidd's, dereferenced, would put
 * aidd's installed packages into every new project.
 */
function isScaffoldSource(source: string): boolean {
	return basename(source) !== 'node_modules';
}
