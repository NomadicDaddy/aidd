import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { findPromptArtifactEncodingViolations } from '../../cli/src/metadata/text-encoding.ts';
import { testTempDir } from '../_helpers/temp.ts';

const UTF16_BYTES = Buffer.from([0xff, 0xfe, 0x41, 0x00]);

async function projectWith(relativePath: string): Promise<string> {
	const projectDir = await testTempDir('encoding-skip-');
	const target = join(projectDir, relativePath);
	await mkdir(dirname(target), { recursive: true });
	await writeFile(target, UTF16_BYTES);
	return projectDir;
}

describe('prompt-artifact encoding guard: skipped .aidd folders', () => {
	test('a UTF-16 file under .aidd/runtime does not stop a run', async () => {
		const projectDir = await projectWith('.aidd/runtime/linux-bind-check/library/note.md');

		expect(await findPromptArtifactEncodingViolations(projectDir)).toEqual([]);
	});

	test('a UTF-16 feature record still stops a run', async () => {
		const projectDir = await projectWith('.aidd/features/example/feature.json');

		expect(await findPromptArtifactEncodingViolations(projectDir)).toEqual([
			{ path: '.aidd/features/example/feature.json', reason: 'UTF-16LE BOM' },
		]);
	});

	test('a UTF-16 root AGENTS.md still stops a run', async () => {
		const projectDir = await projectWith('AGENTS.md');

		expect(await findPromptArtifactEncodingViolations(projectDir)).toEqual([
			{ path: 'AGENTS.md', reason: 'UTF-16LE BOM' },
		]);
	});

	test('only the top-level runtime folder is skipped', async () => {
		const projectDir = await projectWith('.aidd/features/runtime/feature.json');

		expect(await findPromptArtifactEncodingViolations(projectDir)).toEqual([
			{ path: '.aidd/features/runtime/feature.json', reason: 'UTF-16LE BOM' },
		]);
	});
});
