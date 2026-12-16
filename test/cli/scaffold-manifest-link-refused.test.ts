import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A file system that refuses the hard link aidd publishes package.json with (FAT, exFAT, some
// network shares) gets an error saying so, and says only what is true at that point: the root
// scaffold files are in place, package.json and aidd's metadata files are not
// (remediation-scaffold-manifest-publish-explains-a-refused-link). Faking that refusal replaces a
// built-in module, so it runs in its own `bun test` process (Roger #99869): a mocked link must never
// reach the real publication tests in this suite.

const REPO = resolve(import.meta.dir, '..', '..').replaceAll('\\', '/');

interface Observed {
	aiddFile: boolean;
	causeCode: string | undefined;
	manifest: boolean;
	message: string;
	rootFile: boolean;
	stages: string[];
}

function probe(code: string, out: string): string {
	return `import { expect, mock, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Taken before mocking: mock.module rewrites the live namespace.
const real = { ...(await import('node:fs/promises')) };
await mock.module('node:fs/promises', () => ({
	...real,
	link: async () => {
		throw Object.assign(new Error(${JSON.stringify(`${code}: link refused`)}), { code: ${JSON.stringify(code)} });
	},
}));
const { scaffoldProjectAssets } = await import(${JSON.stringify(`${REPO}/cli/src/metadata/scaffold.ts`)});
const { STAGE_PREFIX } = await import(${JSON.stringify(`${REPO}/cli/src/metadata/scaffoldRoot.ts`)});

test('probe', async () => {
	const root = process.cwd();
	const scaffolding = join(root, 'aidd', 'scaffolding');
	await mkdir(join(scaffolding, '.aidd'), { recursive: true });
	await writeFile(join(scaffolding, 'package.json'), '{"name":"scaffold"}\\n');
	await writeFile(join(scaffolding, '.editorconfig'), 'root = true\\n');
	await writeFile(join(scaffolding, '.aidd', 'CHANGELOG.md'), '# Changelog\\n');
	const projectDir = join(root, 'fresh-app');
	const plan = { projectDir, prompt: { phase: 'initializer' }, scope: {} };
	const error = await scaffoldProjectAssets(plan, join(root, 'aidd')).then(
		() => undefined,
		(err) => err,
	);
	expect(error).toBeInstanceOf(Error);
	await writeFile(${JSON.stringify(out)}, JSON.stringify({
		aiddFile: existsSync(join(projectDir, '.aidd', 'CHANGELOG.md')),
		causeCode: error.cause?.code,
		manifest: existsSync(join(projectDir, 'package.json')),
		message: error.message,
		rootFile: existsSync(join(projectDir, '.editorconfig')),
		stages: (await readdir(projectDir)).filter((entry) => entry.startsWith(STAGE_PREFIX)),
	}));
});
`;
}

async function refusedWith(code: string): Promise<Observed> {
	// An apostrophe in the folder: every path the probe embeds must be serialized (Roger #99900).
	const root = await testTempDir(`aidd-link-refused-${code}-o'brien-`);
	try {
		const out = join(root, 'observed.json').replaceAll('\\', '/');
		await writeFile(join(root, 'probe.test.ts'), probe(code, out));
		const child = Bun.spawnSync([process.execPath, 'test', './probe.test.ts'], {
			cwd: root,
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		if (child.exitCode !== 0) throw new Error(`probe failed: ${child.stderr.toString()}`);
		return JSON.parse(await readFile(out, 'utf8')) as Observed;
	} finally {
		await removeTempTree(root);
	}
}

describe('a file system that refuses the hard link', () => {
	for (const code of ['EPERM', 'ENOTSUP', 'EXDEV']) {
		test(`${code}: the error says so, and only the root scaffold is in place`, async () => {
			const observed = await refusedWith(code);

			expect(observed.message).toContain('fresh-app');
			expect(observed.message).toContain('refused the hard link');
			expect(observed.message).toContain(`(${code})`);
			expect(observed.message).toContain(
				"package.json and aidd's metadata files were not written",
			);
			expect(observed.causeCode).toBe(code);
			expect(observed.manifest).toBe(false);
			expect(observed.stages).toEqual([]);
			expect(observed.rootFile).toBe(true);
			expect(observed.aiddFile).toBe(false);
		}, 30_000);
	}
});
