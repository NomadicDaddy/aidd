import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { testTempDir } from '../_helpers/temp.ts';

// A worktree run that parked because another writer kept the project's checkout still appends its
// one ledger line to .aidd/runs.jsonl without the checkout lease: the only project write it makes
// unheld (Roger #46185). That is safe only if appends from separate processes can't tear or
// interleave each other's lines, so this drives the real appendRunSummary from several processes at
// once, with lines far longer than any atomic-write guarantee, and checks every line comes back whole.

const PROCESSES = 6;
const LINES_EACH = 40;
const SUMMARY_CHARS = 64 * 1024;

describe('run ledger appends from concurrent processes', () => {
	test('every line lands whole, none torn or interleaved', async () => {
		const dir = await testTempDir('aidd-ledger-append-');
		const metadataDir = join(dir, '.aidd');
		const module = resolve(import.meta.dir, '../../shared/src/metadata/store/runHistory.ts');
		const writer = join(dir, 'writer.ts');
		await writeFile(
			writer,
			[
				`import { appendRunSummary } from ${JSON.stringify(module)};`,
				'const [metadataDir, writerId] = process.argv.slice(2);',
				`for (let i = 0; i < ${String(LINES_EACH)}; i++) {`,
				`\tawait appendRunSummary(metadataDir, { runId: \`\${writerId}-\${i}\`, summary: writerId.repeat(${String(SUMMARY_CHARS)}) });`,
				'}',
				'',
			].join('\n'),
		);
		const writers = Array.from({ length: PROCESSES }, (_, n) =>
			Bun.spawn([process.execPath, writer, metadataDir, String.fromCharCode(97 + n)], {
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			}),
		);
		expect(await Promise.all(writers.map((proc) => proc.exited))).toEqual(
			Array.from({ length: PROCESSES }, () => 0),
		);
		const lines = (await readFile(join(metadataDir, 'runs.jsonl'), 'utf8')).split('\n');
		expect(lines.pop()).toBe('');
		expect(lines).toHaveLength(PROCESSES * LINES_EACH);
		const ids = new Set<string>();
		for (const line of lines) {
			const entry = JSON.parse(line) as { runId: string; summary: string };
			const writerId = entry.runId.split('-')[0] ?? '';
			expect(entry.summary).toBe(writerId.repeat(SUMMARY_CHARS));
			ids.add(entry.runId);
		}
		expect(ids.size).toBe(PROCESSES * LINES_EACH);
	});
});
