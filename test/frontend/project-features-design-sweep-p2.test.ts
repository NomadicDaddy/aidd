import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const detailRoot = resolve(import.meta.dir, '../../frontend/src/pages/projects/detail');

function detail(file: string): Promise<string> {
	return Bun.file(resolve(detailRoot, file)).text();
}

describe('project features design sweep P2', () => {
	test('the approved-findings action rides in the table strip, and its fallback card is capped', async () => {
		const tab = await detail('FeaturesTab.tsx');
		const row = await detail('FeatureLaunchTargetRow.tsx');

		expect(tab).toContain('actions={auditFindingsWork}');
		expect(tab).toContain('auditFindingsWork && filteredTotal === 0');
		expect(tab).toContain(
			'<Card className="flex max-w-[104rem] flex-wrap items-center gap-2">',
		);
		// Only the capped fallback remains as a standalone card; the old uncapped one is gone.
		expect(tab).not.toContain('<Card className="flex flex-wrap items-center gap-2">');
		expect(row).toContain(
			'<div className="flex flex-wrap items-center gap-2 sm:ml-auto">{actions}</div>',
		);
	});

	test('the action keeps its count, source, title and disabled rule', async () => {
		const work = await detail('AuditFindingsWork.tsx');
		const tab = await detail('FeaturesTab.tsx');

		expect(work).toContain("{count} approved audit finding{count === 1 ? '' : 's'}");
		expect(work).toContain('Work approved findings');
		expect(work).toContain('Launch a coding sweep over all approved audit findings');
		expect(tab).toContain('disabled={isMutating || hasActiveRun}');
	});

	test('the Features intro fits one line at the shared 46ch prose measure', async () => {
		const tab = await detail('FeaturesTab.tsx');
		const sentence = /description="([^"]+)"\s*title="Features"/u.exec(tab)?.[1] ?? '';

		expect(sentence).toBe("Each feature's status, priority, milestone and dependencies.");
		// 46ch holds about 68 characters (lib/typography.ts).
		expect(sentence.length).toBeLessThanOrEqual(68);
	});
});
