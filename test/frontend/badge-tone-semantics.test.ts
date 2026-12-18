import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { featureQuietPriority } from '../../frontend/src/pages/projects/detail/featureQuietPriority.ts';

const FRONTEND_SRC = resolve(import.meta.dir, '../../frontend/src');

async function source(file: string): Promise<string> {
	return await readFile(resolve(FRONTEND_SRC, file), 'utf8');
}

describe('badge tone semantics', () => {
	test('keeps advisory run badges distinct from successful outcomes', async () => {
		const badges = await source('pages/projects/detail/localHistory/LocalRunResultBadges.tsx');

		expect(badges).toContain('<Badge tone="amber">Ledger out of sync</Badge>');
		expect(badges).toContain('<Badge tone="amber">Concurrent source changes</Badge>');
		expect(badges).not.toContain('<Badge tone="teal">Ledger out of sync</Badge>');
	});

	test('keeps inert artifact and draft states neutral', async () => {
		const artifact = await source('pages/projects/detail/ArtifactRow.tsx');
		const interview = await source('pages/projects/detail/InterviewQuestionRow.tsx');

		expect(artifact).toMatch(/<Badge tone="neutral">\s*Not applicable\s*<\/Badge>/u);
		// A waived row (either kind) and a skipped one are neutral; only live status takes its tone.
		expect(artifact).toMatch(
			/if \(waiver\?\.kind === 'deferred'\) return <Badge tone="neutral">deferred<\/Badge>;[\s\S]*?if \(waiver \|\| skipped\) return <Badge tone="neutral">\s*Not applicable\s*<\/Badge>;[\s\S]*?return <Badge tone=\{status\.tone\}>/u,
		);
		expect(interview).toContain('<Badge tone="neutral">Draft</Badge>');
	});

	test('quiets the priority most visible rows hold, so only outliers carry a tone', () => {
		// The sweep's case: twelve P2s and one P1 read as twelve amber warnings.
		const twelveP2 = Array.from({ length: 12 }, () => ({ priority: 2 }));
		expect(featureQuietPriority([...twelveP2, { priority: 1 }])).toBe(2);
		expect(featureQuietPriority([{ priority: 3 }, { priority: 3 }, { priority: 2 }])).toBe(3);
		expect(featureQuietPriority([{ priority: 2 }, { priority: 2 }])).toBe(2);
		// No majority, no quiet priority.
		expect(featureQuietPriority([{ priority: 2 }, { priority: 3 }])).toBeUndefined();
		// P1 is quieted only when every row is P1; beside other priorities it keeps its red.
		expect(featureQuietPriority([{ priority: 1 }, { priority: 1 }])).toBe(1);
		expect(featureQuietPriority([{ priority: 1 }, { priority: 1 }, { priority: 2 }])).toBe(
			undefined,
		);
		expect(featureQuietPriority([{ priority: 1 }])).toBeUndefined();
		expect(featureQuietPriority([{ priority: 1 }, {}])).toBeUndefined();
	});
});
