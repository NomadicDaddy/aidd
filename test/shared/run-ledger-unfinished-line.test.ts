import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { appendRunSummary } from '../../shared/src/metadata/store/runHistory.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A process that dies while it writes, or an editor, can leave runs.jsonl without a last line break.
// The next run's summary was glued to that line, and both were unreadable to every later reader.

const EARLIER = '{"runId":"earlier"}';
const LATER = '{"runId":"later"}';

describe('a run summary after an unfinished ledger line', () => {
	test.each([
		['no ledger yet', undefined, `${LATER}\n`],
		['an empty ledger', '', `${LATER}\n`],
		['a finished line', `${EARLIER}\n`, `${EARLIER}\n${LATER}\n`],
		['a whole record without a line break', EARLIER, `${EARLIER}\n${LATER}\n`],
		[
			'a record that was cut off',
			`${EARLIER}\n{"runId":"cut`,
			`${EARLIER}\n{"runId":"cut\n${LATER}\n`,
		],
	])('after %s it stands on a line of its own', async (_name, before, after) => {
		const metadataDir = join(await testTempDir('aidd-ledger-unfinished-'), '.aidd');
		const ledger = join(metadataDir, 'runs.jsonl');
		await mkdir(metadataDir, { recursive: true });
		if (before !== undefined) await writeFile(ledger, before);

		await appendRunSummary(metadataDir, { runId: 'later' });

		expect(await readFile(ledger, 'utf8')).toBe(after);
	});

	test('after a character of which only the first byte was written', async () => {
		const metadataDir = join(await testTempDir('aidd-ledger-unfinished-'), '.aidd');
		const ledger = join(metadataDir, 'runs.jsonl');
		await mkdir(metadataDir, { recursive: true });
		const cut = Buffer.from('{"a":"é').subarray(0, -1);
		await writeFile(ledger, cut);

		await appendRunSummary(metadataDir, { runId: 'later' });

		expect(await readFile(ledger)).toEqual(Buffer.concat([cut, Buffer.from(`\n${LATER}\n`)]));
	});
});
