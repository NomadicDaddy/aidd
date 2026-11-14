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
		// The actions are siblings in the strip's own row, not a wrapper pushed to the right.
		expect(row).toMatch(/value=\{value\} \/>\s*\{actions\}\s*<\/div>/u);
		expect(row).not.toContain('ml-auto');
	});

	test('count on the left, button on the right, in the strip and the fallback card alike', async () => {
		const work = await detail('AuditFindingsWork.tsx');
		const count = work.indexOf('approved audit finding');
		const pushed = work.indexOf('<span className="sm:ml-auto">');

		// The trailing margin is on the button's own wrapper (a disabled Button sits inside a
		// Tooltip span), after the count, so both placements put the count left and button right.
		expect(pushed).toBeGreaterThan(count);
		expect(work.slice(pushed)).toMatch(/^<span className="sm:ml-auto">\s*<Button/u);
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
