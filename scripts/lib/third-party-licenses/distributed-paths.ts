import { stat } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

import { PUBLIC_DOCUMENT_FILE_ASSETS, PUBLIC_DOCUMENT_ROOT_ASSETS } from '../release/common.ts';
import { type TrackedSurfaces } from './registry-types.ts';

/**
 * The catalog directories and root files published in aidd's source tree. scripts/smokestack/hooks
 * is here because ensureHistoryGuard copies its files into every project aidd guards, so they ship
 * beyond aidd itself like the scaffold does (Morticia L-1 on 6c353a55).
 */
const CORE_CATALOG_DIRS: string[] = [
	'audits',
	'skills',
	'scaffolding',
	'prompts',
	'recipes',
	'scripts/smokestack/hooks',
];

/**
 * Static trees that ship verbatim to a public surface: the control panel's public assets inside
 * the built bundle. aidd's public front door is now beazley.org/projects/aidd/, built in that
 * repository, so no other tree here is published.
 * A root listed here must appear in the registry's publicStaticAssetRoots, so its files are
 * classified like any other distributed material.
 */
const PUBLIC_STATIC_ASSET_ROOTS: string[] = ['frontend/public'];

const REQUIRED_FILE_ASSETS: string[] = [
	'VERSION',
	'config.json.example',
	'LICENSE',
	'THIRD-PARTY-LICENSES.md',
];

export interface PackagedTrackedSurfaces {
	catalogRoots: string[];
	publicDocumentPaths: string[];
	publicDocumentRoots: string[];
	publicStaticAssetRoots: string[];
}

function uniqueSorted(paths: readonly string[]): string[] {
	return [...new Set(paths)].sort();
}

export function expectedPackagedTrackedSurfaces(): PackagedTrackedSurfaces {
	return {
		catalogRoots: uniqueSorted(CORE_CATALOG_DIRS),
		publicDocumentPaths: uniqueSorted([
			...REQUIRED_FILE_ASSETS,
			...PUBLIC_DOCUMENT_FILE_ASSETS,
		]),
		publicDocumentRoots: uniqueSorted(PUBLIC_DOCUMENT_ROOT_ASSETS),
		publicStaticAssetRoots: uniqueSorted(PUBLIC_STATIC_ASSET_ROOTS),
	};
}

function safeRelativePath(configuredPath: string): string {
	const normalizedPath = configuredPath.replaceAll('\\', '/');
	if (
		normalizedPath.length === 0 ||
		normalizedPath === '.' ||
		normalizedPath.startsWith('../') ||
		normalizedPath.includes('/../') ||
		isAbsolute(configuredPath) ||
		normalize(configuredPath).replaceAll('\\', '/') !== normalizedPath
	) {
		throw new Error(`Distributed surface path is not repository-relative: ${configuredPath}`);
	}
	return normalizedPath;
}

/**
 * Files under the distributed surfaces that a release would carry: tracked files and untracked ones
 * git does not ignore. Untracked files count because the gate's job is to catch a new file before it
 * is committed; listing tracked files only let a new unclassified panel script pass a full gate and
 * fail only once committed (fa764811). `-z` because git quotes a name with an accent or a quote mark
 * in its plain listing, and that spelling exists nowhere on disk.
 */
export async function listDistributableFiles(
	root: string,
	targets: readonly string[],
): Promise<string[]> {
	const safeTargets = targets.map(safeRelativePath);
	const command = [
		'ls-files',
		'--cached',
		'--others',
		'--exclude-standard',
		'-z',
		'--',
		...safeTargets,
	];
	const proc = Bun.spawn(['git', '-C', root, ...command], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [code, stderr, stdout] = await Promise.all([
		proc.exited,
		new Response(proc.stderr).text(),
		new Response(proc.stdout).text(),
	]);
	if (code !== 0) {
		throw new Error(`Cannot enumerate distributed files: ${stderr.trim()}`);
	}
	const trackedPaths = uniqueSorted(stdout.split('\0').filter(Boolean));
	const existingPaths = await Promise.all(
		trackedPaths.map(async (path) => {
			const info = await stat(join(root, path)).catch(() => null);
			return info?.isFile() === true ? path : null;
		}),
	);
	return existingPaths.filter((path): path is string => path !== null);
}

function belongsToSurfaces(path: string, surfaces: TrackedSurfaces): boolean {
	if (surfaces.publicDocumentPaths.includes(path)) return true;
	return [
		...surfaces.catalogRoots,
		...surfaces.publicDocumentRoots,
		...surfaces.publicStaticAssetRoots,
	].some((root) => path.startsWith(`${root}/`));
}

export async function discoverDistributedPaths(
	root: string,
	surfaces: TrackedSurfaces,
	registeredPaths: readonly string[],
): Promise<string[]> {
	const targets = [
		...surfaces.catalogRoots,
		...surfaces.publicDocumentPaths,
		...surfaces.publicDocumentRoots,
		...surfaces.publicStaticAssetRoots,
	].map(safeRelativePath);
	const paths = new Set(await listDistributableFiles(root, targets));
	for (const registeredPath of registeredPaths) {
		const safePath = safeRelativePath(registeredPath);
		if (belongsToSurfaces(safePath, surfaces)) paths.add(safePath);
	}
	return uniqueSorted([...paths]);
}
