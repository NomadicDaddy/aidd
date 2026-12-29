import { gitOutput } from 'aidd-shared/lib/gitOutput';
import { removeTempTree } from 'aidd-shared/lib/remove-temp-tree';
import { type AppDeclaration, fixtureFolder } from 'aidd-shared/metadata/app-declaration';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** A copy older than this belongs to no run that is still going. */
const STALE_COPY_MS = 24 * 60 * 60 * 1000;

/** Remove the copies earlier runs could not. */
async function sweepStaleCopies(root: string): Promise<void> {
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const copy = join(root, entry.name);
		const info = await stat(copy).catch(() => null);
		if (info && Date.now() - info.mtimeMs > STALE_COPY_MS) await removeAppData(copy);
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
	if ((await fixtureFolder(repoDir, declaration)) === null) {
		throw new Error(`its fixture folder \`${fixture}\` is missing`);
	}
	const listed = await gitOutput(repoDir, ['ls-files', '-z', '--', `:(literal)${fixture}`]);
	const files = (listed ?? '').split('\0').filter((path) => path.startsWith(`${fixture}/`));
	if (files.length === 0) throw new Error(`its fixture folder \`${fixture}\` is not committed`);
	for (const file of files) {
		if (!(await lstat(join(repoDir, file))).isFile()) {
			throw new Error(`\`${file}\` is not a regular file`);
		}
	}

	const root = metadataPath(repoDir, 'runtime', 'app-data');
	await mkdir(root, { recursive: true });
	// The copies stay out of git in a project that tracks its metadata.
	await writeFile(join(root, '.gitignore'), '*\n');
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
