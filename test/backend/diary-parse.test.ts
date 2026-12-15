import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { diaryEntryId, parseDiaryEntry } from '../../backend/src/services/diary/parse.ts';
import { scanProjectDiary } from '../../backend/src/services/diary/scan.ts';
import { testTempDir } from '../_helpers/temp.ts';

const base = {
	entryDate: '2026-06-12',
	fileMtimeMs: 1_700_000_000_000,
	filePath: 'd:/applications/demo/.aidd/diary/2026/06/12.md',
	projectName: 'demo',
	projectPath: 'd:/applications/demo',
};

function body(frontmatter: string, content: string): string {
	return `---\n${frontmatter}\n---\n\n${content}`;
}

describe('parseDiaryEntry', () => {
	test('parses frontmatter fields and computes a stable id', () => {
		const parsed = parseDiaryEntry({
			...base,
			body: body(
				"date: 2026-06-12\nproject: demo\ntitle: 'The Reconcile Refactor'\nphase: Backend\nsummary: 'Indexing landed.'",
				'# Friday, June 12, 2026 — The Reconcile Refactor\n\nBody.',
			),
		});
		expect('error' in parsed).toBe(false);
		if ('error' in parsed) return;
		expect(parsed.title).toBe('The Reconcile Refactor');
		expect(parsed.phase).toBe('Backend');
		expect(parsed.summary).toBe('Indexing landed.');
		expect(parsed.id).toBe(diaryEntryId(base.projectPath, base.entryDate));
		expect(parsed.contentHash.length).toBeGreaterThan(0);
	});

	test('falls back to the H1 when no frontmatter title is present', () => {
		const parsed = parseDiaryEntry({
			...base,
			body: '# A Day Without Frontmatter Title\n\nBody.',
		});
		expect('error' in parsed).toBe(false);
		if ('error' in parsed) return;
		expect(parsed.title).toBe('A Day Without Frontmatter Title');
	});

	test('rejects a frontmatter date that disagrees with the path date', () => {
		const parsed = parseDiaryEntry({
			...base,
			body: body("date: 2026-06-13\ntitle: 'Mismatch'", '# Mismatch'),
		});
		expect('error' in parsed).toBe(true);
	});

	test('rejects an entry with neither frontmatter title nor H1', () => {
		const parsed = parseDiaryEntry({ ...base, body: 'just a paragraph, no heading' });
		expect('error' in parsed).toBe(true);
	});

	test('drops an unknown phase value rather than failing', () => {
		const parsed = parseDiaryEntry({
			...base,
			body: body("title: 'X'\nphase: Nonsense", '# X'),
		});
		expect('error' in parsed).toBe(false);
		if ('error' in parsed) return;
		expect(parsed.phase).toBeNull();
	});

	test('content hash is stable for identical bodies and differs on change', () => {
		const a = parseDiaryEntry({ ...base, body: body("title: 'X'", '# X\n\nsame') });
		const b = parseDiaryEntry({ ...base, body: body("title: 'X'", '# X\n\nsame') });
		const c = parseDiaryEntry({ ...base, body: body("title: 'X'", '# X\n\ndifferent') });
		if ('error' in a || 'error' in b || 'error' in c) throw new Error('unexpected parse error');
		expect(a.contentHash).toBe(b.contentHash);
		expect(a.contentHash).not.toBe(c.contentHash);
	});

	test('id folds slash and case so path variants collapse to one id', () => {
		expect(diaryEntryId('D:\\applications\\Demo', '2026-06-12')).toBe(
			diaryEntryId('d:/applications/demo', '2026-06-12'),
		);
	});
});

// A diary entry whose frontmatter is there but can't be read is reported, never indexed with its
// summary and phase silently dropped (diary-frontmatter-parse-failure-is-reported).
describe('frontmatter that does not parse', () => {
	test('a backslash-escaped quote inside single quotes is reported as an entry error', () => {
		const parsed = parseDiaryEntry({
			...base,
			body: body("title: 'X'\nsummary: 'Phillip\\'s blueprint'", '# X'),
		});
		expect(parsed).toEqual({ error: expect.stringContaining('invalid YAML frontmatter') });
	});

	test('a doubled quote indexes with its summary', () => {
		const parsed = parseDiaryEntry({
			...base,
			body: body("title: 'X'\nsummary: 'Phillip''s blueprint'", '# X'),
		});
		if ('error' in parsed) throw new Error(parsed.error);
		expect(parsed.summary).toBe("Phillip's blueprint");
	});

	test('frontmatter that is not a mapping is reported', () => {
		const parsed = parseDiaryEntry({ ...base, body: body('- just\n- a list', '# X') });
		expect(parsed).toEqual({ error: expect.stringContaining('YAML mapping') });
	});

	test('an entry that opens with a longer dashed line has no frontmatter and keeps its H1', () => {
		const parsed = parseDiaryEntry({ ...base, body: '----\n\n# Old Style Entry\n\nBody.' });
		if ('error' in parsed) throw new Error(parsed.error);
		expect(parsed.title).toBe('Old Style Entry');
	});
});

describe('the diary scan', () => {
	test('names the file whose frontmatter does not parse among its skipped entries', async () => {
		const project = await testTempDir('diary-frontmatter-scan');
		const dir = join(project, '.aidd', 'diary', '2026', '06');
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, '12.md'), body("title: 'X'\nsummary: 'Phillip\\'s'", '# X'));
		await writeFile(join(dir, '13.md'), body("title: 'Y'\nsummary: 'Phillip''s'", '# Y'));

		const scanned = await scanProjectDiary(project, 'demo');

		expect(scanned.entries.map((entry) => entry.entryDate)).toEqual(['2026-06-13']);
		expect(scanned.skipped).toEqual([
			{
				error: expect.stringContaining('invalid YAML frontmatter'),
				path: join(dir, '12.md'),
			},
		]);
	});
});
