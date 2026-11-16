import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { readManifestVersion } from '../../backend/src/services/projectMetadata/manifestVersion.ts';
import { gatherVersionInfo } from '../../backend/src/services/projectMetadata/versionHelpers.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// A project's version comes from package.json, or else from its own manifest (Phillip #54298:
// repose, a Rust workspace, showed "Not declared").

async function project(files: Record<string, string>): Promise<string> {
	const dir = await testTempDir('aidd-manifest-version-');
	for (const [name, body] of Object.entries(files)) {
		await mkdir(dirname(join(dir, name)), { recursive: true });
		await writeFile(join(dir, name), body);
	}
	return dir;
}

async function versionOf(files: Record<string, string>): Promise<null | string> {
	const dir = await project(files);
	try {
		return await readManifestVersion(dir);
	} finally {
		await removeTempTree(dir);
	}
}

// repose's own layout: a workspace version both member crates inherit.
const REPOSE = {
	'Cargo.toml':
		'[workspace]\nresolver = "3"\nmembers = ["crates/core", "crates/app"]\n\n[workspace.package]\nversion = "1.5.0"\nedition = "2024"\n',
	'crates/app/Cargo.toml': '[package]\nname = "repose"\nversion.workspace = true\n',
	'crates/core/Cargo.toml': '[package]\nname = "repose-core"\nversion.workspace = true\n',
};

describe('a version declared in a manifest other than package.json', () => {
	test("is a Cargo workspace's, which its members inherit", async () => {
		expect(await versionOf(REPOSE)).toBe('1.5.0');
	});

	test("is a single Cargo package's", async () => {
		expect(
			await versionOf({ 'Cargo.toml': '[package]\nname = "x"\nversion = "0.3.1"\n' }),
		).toBe('0.3.1');
	});

	test("is pyproject's [project] or Poetry's, but not a dynamic one", async () => {
		expect(
			await versionOf({ 'pyproject.toml': '[project]\nname = "x"\nversion = "2.0.0"\n' }),
		).toBe('2.0.0');
		expect(
			await versionOf({ 'pyproject.toml': '[tool.poetry]\nname = "x"\nversion = "0.9"\n' }),
		).toBe('0.9');
		expect(
			await versionOf({
				'pyproject.toml': '[project]\nname = "x"\ndynamic = ["version"]\nversion = "1.0"\n',
			}),
		).toBeNull();
	});

	test("is a PowerShell module manifest's ModuleVersion", async () => {
		expect(
			await versionOf({
				'fifi.psd1': "@{\n    RootModule = 'fifi.psm1'\n    ModuleVersion = '1.2'\n}\n",
			}),
		).toBe('1.2');
	});

	test("is Gradle's versionName, Kotlin or Groovy", async () => {
		expect(
			await versionOf({
				'app/build.gradle.kts':
					'android {\n    defaultConfig {\n        versionName = "0.1.0"\n    }\n}\n',
			}),
		).toBe('0.1.0');
		expect(
			await versionOf({
				'build.gradle':
					"android {\n    defaultConfig {\n        versionName '3.4'\n    }\n}\n",
			}),
		).toBe('3.4');
	});

	test('is nothing when no manifest declares one, or one cannot be parsed', async () => {
		expect(await versionOf({ 'README.md': '# x\n' })).toBeNull();
		expect(await versionOf({ 'Cargo.toml': '[package\nversion = "1.0"\n' })).toBeNull();
		expect(await versionOf({ 'Cargo.toml': '[workspace]\nmembers = []\n' })).toBeNull();
	});

	// A manifest that exists but can't be read (here a directory where a file should be, which
	// raises EISDIR; EACCES and EPERM go the same way) must not fail the project (Roger 5Q-2).
	test('moves on past a manifest that cannot be read, to a later one that declares a version', async () => {
		expect(
			await versionOf({
				'Cargo.toml/x': '',
				'a.psd1/x': '',
				'b.psd1': "@{\n    ModuleVersion = '4.2'\n}\n",
			}),
		).toBe('4.2');
		expect(
			await versionOf({
				'app/build.gradle.kts/x': '',
				'build.gradle':
					"android {\n    defaultConfig {\n        versionName '5.0'\n    }\n}\n",
			}),
		).toBe('5.0');
	});

	test('is nothing, without failing, when every manifest present cannot be read', async () => {
		expect(await versionOf({ 'Cargo.toml/x': '', 'pyproject.toml/x': '' })).toBeNull();
	});
});

describe("a project's listed version", () => {
	test('comes from package.json first, then from the manifest', async () => {
		const both = await project({ ...REPOSE, 'package.json': '{"name":"x","version":"9.9.9"}' });
		const cargoOnly = await project(REPOSE);
		try {
			expect((await gatherVersionInfo(both)).appVersion).toBe('9.9.9');
			expect((await gatherVersionInfo(cargoOnly)).appVersion).toBe('1.5.0');
		} finally {
			await removeTempTree(both);
			await removeTempTree(cargoOnly);
		}
	});
});
