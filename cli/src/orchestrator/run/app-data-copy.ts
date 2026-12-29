import { pathIsInside, physical } from 'aidd-shared/git/owned-git-file';
import { gitOutput } from 'aidd-shared/lib/gitOutput';
import { removeTempTree } from 'aidd-shared/lib/remove-temp-tree';
import { type AppDeclaration, fixtureFolder } from 'aidd-shared/metadata/app-declaration';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** A copy older than this belongs to no run that is still going. */
const STALE_COPY_MS = 24 * 60 * 60 * 1000;

/** The folder beside the copies that holds the runs' claims on an app's port (app-port-claim.ts). */
export const PORT_CLAIMS = 'ports';

/** The folder a checkout's fixture copies and port claims are kept in. */
export function appDataRoot(dir: string): string {
	return metadataPath(dir, 'runtime', 'app-data');
}

/** Make that folder, and keep it out of git in a project that tracks its metadata. */
export async function makeAppDataRoot(dir: string): Promise<string> {
	const root = appDataRoot(dir);
	await mkdir(root, { recursive: true });
	await writeFile(join(root, '.gitignore'), '*\n');
	return root;
}

/** Remove the copies earlier runs could not. */
async function sweepStaleCopies(root: string): Promise<void> {
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name === PORT_CLAIMS) continue;
		const copy = join(root, entry.name);
		const info = await stat(copy).catch(() => null);
		if (info && Date.now() - info.mtimeMs > STALE_COPY_MS) await removeAppData(copy);
	}
}

/**
 * The files git tracks in the declared fixture, from the checkout's root.
 * @throws Error saying why they can't be used.
 */
async function fixtureFiles(repoDir: string, declaration: AppDeclaration): Promise<string[]> {
	const { fixture } = declaration;
	const folder = await fixtureFolder(repoDir, declaration);
	if (folder === null) throw new Error(`its fixture folder \`${fixture}\` is missing`);
	const listed = await gitOutput(repoDir, ['ls-files', '-z', '--', `:(literal)${fixture}`]);
	const files = (listed ?? '').split('\0').filter((path) => path.startsWith(`${fixture}/`));
	if (files.length === 0) throw new Error(`its fixture folder \`${fixture}\` is not committed`);
	for (const file of files) await assertOwnFile(repoDir, folder, file);
	return files;
}

/** Refuse a link, and a file below a link that leads out of the fixture. */
async function assertOwnFile(repoDir: string, folder: string, file: string): Promise<void> {
	const path = join(repoDir, file);
	if (!(await lstat(path)).isFile()) throw new Error(`\`${file}\` is not a regular file`);
	if (!pathIsInside(folder, physical(path) ?? repoDir)) {
		throw new Error(`\`${file}\` is not inside the fixture folder`);
	}
}

/**
 * Copy the declared fixture into a fresh folder of the run's own checkout. Only files git tracks
 * are copied: an ignored or untracked file beside them may be somebody's real data.
 * @param repoDir The checkout the run works in.
 * @param declaration The project's app declaration.
 * @returns The new folder's path, written with forward slashes.
 * @throws Error saying why no copy could be made.
 */
export async function copyFixture(repoDir: string, declaration: AppDeclaration): Promise<string> {
	const { fixture } = declaration;
	const files = await fixtureFiles(repoDir, declaration);
	const root = await makeAppDataRoot(repoDir);
	await sweepStaleCopies(root);
	const copy = join(root, randomUUID().slice(0, 13));
	for (const file of files) {
		const target = join(copy, file.slice(fixture.length + 1));
		await mkdir(dirname(target), { recursive: true });
		await copyFile(join(repoDir, file), target);
	}
	return resolve(copy).replaceAll('\\', '/');
}

/** Remove a copy. One that something still holds open is left for a later run's sweep. */
export async function removeAppData(copy: string): Promise<void> {
	await removeTempTree(copy).catch(() => undefined);
}
