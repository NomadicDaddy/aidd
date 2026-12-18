import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// The shared-component polish requirements now live in the feature that owns each surface:
// filesystem-paths-render-one-way, project-detail-audits-tab, execution-identity-badge-resilience,
// docs-outline-target-spacing, clicking-priority-box-chip-allow-me,
// need-history-tab-shows-timeline-feature, shared-ui-primitives-pass criteria 61 and 62,
// project-milestone-manager, execution-identity-badges, project-maturity,
// project-usage-cost-breakdown, projects-discovery-sync-filters, single-user-report-form,
// scheduled-tasks criterion 12, settings-tabs-polish criterion 15, skill-catalog criterion 14,
// and projects-runs-ui criterion 68. Each test names the surface it settles; rendered markup is
// asserted where a static render can reach the state, and source where the component needs a
// live hook or an opened menu.

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

async function source(file: string): Promise<string> {
	return await Bun.file(resolve(FRONTEND_ROOT, 'src', file)).text();
}

function render(body: string): string {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		body,
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

describe('shared-component polish sweep', () => {
	test('an audit path wraps after a separator, never inside a segment', () => {
		const markup = render(
			[
				"import { FilePath } from './src/components/shared/FilePath.tsx';",
				'console.log(renderToStaticMarkup(createElement(FilePath, {',
				"\tpath: 'D:/applications.worktrees/aidd/jimmy/sweep-db5fc123/audits/DEAD_CODE.md',",
				'\twrapAtSeparators: true,',
				'})));',
			].join('\n'),
		);
		// break-words, not break-all: the hash 'sweep-db5fc123' can no longer split into '…12'
		// and a second line reading as a path that starts '3/audits/'.
		expect(markup).toContain('break-words');
		expect(markup).not.toContain('break-all');
		expect(markup).toContain('sweep-db5fc123/<wbr/>audits/<wbr/>DEAD_CODE.md');
	});

	test('a permission toggle is amber only while it is on', () => {
		const markup = (checked: boolean) =>
			render(
				[
					"import { FieldCheckbox } from './src/components/ui/field.tsx';",
					'console.log(renderToStaticMarkup(createElement(FieldCheckbox, {',
					`\tchecked: ${checked}, label: 'Allow edits', onChange: () => {}, tone: 'amber',`,
					'})));',
				].join('\n'),
			);
		const off = markup(false);
		const on = markup(true);
		expect(off).toContain('border-border');
		expect(off).not.toContain('amber');
		expect(on).toContain('amber');
		expect(on).not.toContain(' border-border ');
	});

	test('identity segments are read with pauses between them', () => {
		const markup = render(
			[
				"import { ExecutionIdentityBadges } from './src/components/shared/ExecutionIdentityBadges.tsx';",
				'console.log(renderToStaticMarkup(createElement(ExecutionIdentityBadges, {',
				"\tbackend: 'native', model: 'glm-5.3', reasoningEffort: 'high', withTooltip: false,",
				'})));',
			].join('\n'),
		);
		// Two separators for three segments, so the name reads 'Native, glm-5.3, high'.
		expect(markup.match(/<span class="sr-only">, <\/span>/gu)).toHaveLength(2);

		// Item 3, the Gauge-drop branch: the reasoning segment is a reversed one-line wrapping row
		// with its icon after the text in the DOM, so a narrow host wraps the icon out of sight
		// before the text shrinks to a fragment. There is still no width floor on it.
		const segment = /<span class="([^"]*flex-row-reverse[^"]*)">([\s\S]*)$/u.exec(markup);
		expect(segment).not.toBeNull();
		const [, segmentClass = '', inner = ''] = segment ?? [];
		for (const part of [
			'flex-wrap',
			'max-h-6',
			'overflow-hidden',
			'content-start',
			'gap-y-3',
		]) {
			expect(segmentClass).toContain(part);
		}
		expect(segmentClass).not.toMatch(/\bmin-w-(?!0)/u);
		expect(inner).toContain('mr-auto');
		expect(inner.indexOf('high')).toBeLessThan(inner.indexOf('<svg'));
	});

	test("the Badge Lab's clip verdict measures painted text, not screen-reader separators", async () => {
		// A 1px sr-only span always reports overflow, which turned fitting specimens CLIPPED.
		expect(await source('pages/settings/ExecutionIdentityConstrainedSpecimens.tsx')).toContain(
			"root.querySelectorAll<HTMLElement>('*:not(.sr-only)')",
		);
	});

	test('an unlabelled launch target chip still says what it sets', async () => {
		expect(await source('components/shared/LaunchTargetControl.tsx')).toContain(
			'<span className="sr-only">Launch target: </span>',
		);
		const stage = await source('pages/projects/detail/MaturityStageBlock.tsx');
		expect(stage.match(/<span className="sr-only">, <\/span>/gu)).toHaveLength(3);
	});

	test('progress tracks share the perceptible hairline token', async () => {
		for (const file of [
			'pages/projects/detail/MilestoneRowParts.tsx',
			'pages/projects/ProjectsTableCells.tsx',
			'pages/projects/detail/InterviewTab.tsx',
		]) {
			const text = await source(file);
			expect(text).toContain('rounded-full bg-control-border');
			expect(text).not.toContain('rounded-full bg-muted"');
		}
	});

	test('a partial maturity stage is progress, not a warning', async () => {
		// The ring now draws coverage, not stages; the stage icon and badge carry stage status.
		const ring = await source('components/shared/MaturityRing.tsx');
		const stages = await source('pages/projects/detail/maturityOverviewUtils.ts');
		expect(stages).toContain("if (stage.status === 'partial') return 'teal';");
		expect(ring).not.toContain('toneStroke.amber');
	});

	test('a row whose label only restates its path leads with the path, in mono', () => {
		const row = (identifier: string, label: string) =>
			render(
				[
					"import { ArtifactInventoryRow } from './src/pages/projects/detail/ArtifactInventoryRow.tsx';",
					'console.log(renderToStaticMarkup(createElement(ArtifactInventoryRow, {',
					`\tbadges: null, disabled: false, identifier: ${JSON.stringify(identifier)},`,
					`\tlabel: ${JSON.stringify(label)}, skipped: false, viewerTarget: null,`,
					'})));',
				].join('\n'),
			);
		// The real callers always pass a label, and for questions.md and docs/ it equals the slug.
		const bare = row('docs/', 'docs/');
		expect(bare).toContain('font-medium text-foreground font-mono">docs/</span>');
		// The Artifacts tab catalog's real pairs: a basename label for an .aidd path.
		expect(row('.aidd/questions.md', 'questions.md')).toContain(
			'font-medium text-foreground font-mono">questions.md</span>',
		);
		expect(row('.aidd/responses', 'responses/')).toContain(
			'font-medium text-foreground font-mono">responses/</span>',
		);
		// Human writing keeps the body face, even when it normalises to the identifier.
		expect(row('deploy-config', 'Deploy config')).toContain(
			'font-medium text-foreground">Deploy config</span>',
		);
		const named = row('questions.md', 'Interview questions');
		expect(named).toContain('text-foreground">Interview questions</span>');
		expect(named).toContain('font-mono text-xs text-muted-foreground">questions.md');
	});

	test('an unreported cost steps back from reported dollars', async () => {
		const panel = await source('pages/projects/detail/ProjectUsagePanel.tsx');
		expect(panel).toContain('usage.runsWithReportedCost === 0');
		expect(panel).toContain("'font-normal text-muted-foreground tabular-nums'");
		expect(panel.match(/costValueClass\(usage\)/gu)).toHaveLength(2);
	});

	test('a destructive menu item starts its own group', async () => {
		const menu = await source('components/ui/dropdown-menu.tsx');
		expect(menu).toContain("items[index - 1]?.['data-tone'] !== 'danger'");
		expect(menu).toContain('<div className="my-1 border-t border-border" role="separator" />');
	});

	test('a dialog textarea fills its row instead of the prose cap', async () => {
		const styles = await source('lib/formStyles.ts');
		expect(styles).toContain(
			"export const dialogTextareaClass = cn(textareaClass, 'max-w-none');",
		);
		for (const file of [
			'components/layout/ProjectReportDialog.tsx',
			'pages/projects/detail/MilestoneFormDialog.tsx',
			'pages/projects/detail/workingTree/CommitMessageDialog.tsx',
		]) {
			expect(await source(file)).toContain('dialogTextareaClass');
		}
	});

	test('an untouched field is not told off by the first click elsewhere', async () => {
		expect(await source('components/layout/ProjectReportDialog.tsx')).toContain(
			'if (description.length > 0) setDescriptionTouched(true);',
		);
		expect(await source('components/shared/DirectiveLaunchModal.tsx')).toContain(
			'if (prompt.length > 0) setPromptTouched(true);',
		);
	});

	test('the audit editors size to the viewport, not a fixed pixel floor', async () => {
		for (const file of [
			'pages/audits/tabs/AuditDefinitionEditor.tsx',
			'pages/audits/tabs/OverridesRulesCard.tsx',
		]) {
			const text = await source(file);
			expect(text).toContain('auditFileEditorHeightClass');
			expect(text).not.toMatch(/min-h-\[(?:320|260)px\]/u);
		}
	});

	test('a cron schedule shows its reading, not only a hover title', async () => {
		const card = await source('pages/scheduled/ScheduledTaskCard.tsx');
		expect(card).toContain(
			'<p className="text-sm text-muted-foreground">{scheduleDescription}</p>',
		);
		expect(card).not.toContain('title={scheduleDescription');
	});

	test('the badge lab waits for the widest specimen before four columns', async () => {
		const lab = await source('pages/settings/ExecutionIdentityBadgeLabPage.tsx');
		expect(lab).toContain('@min-[32rem]:grid-cols-2 @min-[122rem]:grid-cols-4');
	});

	test('the skill path placeholder reads as an example', async () => {
		expect(await source('pages/skills/SkillImportDialog.tsx')).toContain(
			'placeholder="e.g. D:\\skills\\my-skill"',
		);
	});
});
