import { randomUUID } from 'node:crypto';
import { cp, link, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { pathExists } from './scaffoldFs.ts';
import { namedScaffoldManifest } from './scaffoldManifest.ts';

// The root manifest is installed apart from these files; see copyScaffoldFiles.
const MANIFEST = 'package.json';
export const STAGE_PREFIX = `.${MANIFEST}.aidd-scaffold-`;
const rootScaffoldFiles = [
	'.editorconfig',
	'.gitattributes',
	'.gitignore',
	'.prettierignore',
	'.prettierrc',
	'eslint.config.js',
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
		// The package.json is what marks the root contract as the project's own, so it is named
		// first and published last: a run that fails before then leaves no manifest, and its retry
		// fills in whatever is still missing instead of taking a half-copied root as the project's.
		const manifestSource = join(source, MANIFEST);
		const manifest =
			allowsTarget(MANIFEST) && (await pathExists(manifestSource))
				? await namedScaffoldManifest(manifestSource, projectDir)
				: null;
		await copyMissingEntries(source, projectDir, rootScaffoldFiles.filter(allowsTarget));
		await fillMissingDirEntries(source, projectDir, rootScaffoldDirs.filter(allowsTarget));
		if (manifest !== null) await publishManifest(projectDir, manifest);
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

/**
 * Copies each scaffold folder file by file, adding only what the project lacks. A folder that
 * exists is filled in rather than skipped, so a retry completes one a failed run left half copied;
 * a file already there, the project's or an earlier run's, is never overwritten. One limit: a
 * file cut short by a crash inside its own copy counts as present, and the retry keeps it.
 */
async function fillMissingDirEntries(
	sourceDir: string,
	targetDir: string,
	dirs: string[],
): Promise<void> {
	for (const dir of dirs) {
		const source = join(sourceDir, dir);
		if (!(await pathExists(source))) continue;
		await cp(source, join(targetDir, dir), {
			dereference: true,
			errorOnExist: false,
			filter: isScaffoldSource,
			force: false,
			recursive: true,
		});
	}
}

/**
 * Publishes the named manifest whole and never over another. The bytes go to a stage only this
 * call owns, created exclusively, and a same-directory hard link makes them package.json in one
 * step that fails if a package.json is already there, so a write that fails part way leaves no
 * manifest for the next run to take as the project's own, and one that appeared meanwhile is kept.
 * The stage is removed whether the write, the link or neither failed.
 */
export async function publishManifest(projectDir: string, manifest: string): Promise<void> {
	const target = join(projectDir, MANIFEST);
	const staged = join(projectDir, `${STAGE_PREFIX}${randomUUID()}`);
	try {
		await writeFile(staged, manifest, { flag: 'wx' });
		await linkOrExplainRefusal(staged, target, projectDir);
	} finally {
		await rm(staged, { force: true });
	}
}

// The error codes with which a file system refuses a hard link outright: FAT and exFAT, a network
// share that doesn't support links, or a stage on another device. EEXIST is not among them: it means
// a package.json is already there, which keeps its own handling.
const LINK_REFUSED = new Set(['ENOTSUP', 'EPERM', 'EXDEV']);

/**
 * Link the stage to package.json, turning a file system's refusal into an error that says what
 * happened and what is left. The metadata scaffold is copied after this, so it isn't there either.
 * @param staged The private stage file.
 * @param target The project's package.json.
 * @param projectDir The project folder, named in the error.
 */
async function linkOrExplainRefusal(
	staged: string,
	target: string,
	projectDir: string,
): Promise<void> {
	try {
		await link(staged, target);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === undefined || !LINK_REFUSED.has(code)) throw err;
		throw new Error(
			`Could not add package.json to ${projectDir}: its file system refused the hard link aidd uses to publish package.json without ever replacing one (${code}). The root scaffold files are in place; package.json and aidd's metadata files were not written. Run it again after moving the project to a file system that supports hard links.`,
			{ cause: err },
		);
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
