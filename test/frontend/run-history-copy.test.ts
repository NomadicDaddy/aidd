import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

// The gitignored .aidd documents here are also inputs of the gate's `test` step in
// scripts/smokestack/smokestack.json: its git inventory cannot see them, so a change to one would
// otherwise replay a stale pass. Keep the two lists together.
const RUN_HISTORY_COPY_TEST_INPUTS = [
	'frontend/src/pages/runs/RunsPage.tsx',
	'frontend/src/pages/projects/ProjectDetailPage.tsx',
	'frontend/src/pages/projects/ProjectsPage.tsx',
	'frontend/src/pages/projects/detail/RunsTab.tsx',
	'frontend/src/pages/projects/detail/localHistory/LocalAiddHistoryPanel.tsx',
	'frontend/src/api/types.ts',
	'backend/src/services/projectMetadata.ts',
	'backend/src/services/runService.ts',
	'.aidd/assertions.md',
	'.aidd/screen-map.md',
	'.aidd/testing-scenarios.md',
] as const;

const confusingHistoryTerms = [
	'web-managed',
	'web managed',
	'project-local',
	'local ledger',
	'separate from web-managed',
	'last web run',
	'web run:',
];

describe('run history copy', () => {
	test('does not expose confusing web-managed or project-local history terms', async () => {
		const violations: string[] = [];
		for (const file of RUN_HISTORY_COPY_TEST_INPUTS) {
			let content: string;
			try {
				content = await readFile(join(process.cwd(), file), 'utf8');
			} catch (err) {
				// Some checked files (e.g. the maintainer's own .aidd/ docs) are gitignored and
				// absent in a fresh clone; skip what isn't present rather than failing the suite.
				if ((err as { code?: string }).code === 'ENOENT') continue;
				throw err;
			}
			const normalized = content.toLowerCase();
			for (const term of confusingHistoryTerms) {
				if (normalized.includes(term)) violations.push(`${file}: ${term}`);
			}
		}

		expect(violations).toEqual([]);
	});
});
