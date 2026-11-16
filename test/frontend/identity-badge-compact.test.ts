import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

function read(...segments: string[]): Promise<string> {
	return Bun.file(join(FRONTEND_ROOT, 'src', ...segments)).text();
}

function render(props: Record<string, boolean | null | string>): string {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { ExecutionIdentityBadges } from './src/components/shared/ExecutionIdentityBadges.tsx';",
		`console.log(renderToStaticMarkup(createElement(ExecutionIdentityBadges, ${JSON.stringify(props)})));`,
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

function renderDetails(props: Record<string, null | string>): string {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { ExecutionIdentityDetails } from './src/components/shared/ExecutionIdentityBadges.tsx';",
		`console.log(renderToStaticMarkup(createElement(ExecutionIdentityDetails, ${JSON.stringify(props)})));`,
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

const full = { backend: 'codex', model: 'gpt-6-astra', reasoningEffort: 'high' };

describe('execution identity survives a narrow column', () => {
	test('compact retains canonical CLI, model, and reasoning labels', () => {
		const html = render({ ...full, variant: 'compact' });

		// Compact removes width floors, not facts. Each segment may truncate independently in a
		// narrow cell, while its text remains present and the tooltip preserves the complete values.
		expect(html).toContain('>Codex<');
		expect(html).toContain('>gpt-6-astra<');
		expect(html).toContain('>high<');
		expect(html).not.toContain('lucide-square-terminal');
		expect(html).not.toContain('lucide-gauge');
		expect(html).toContain('flex-auto');
		expect(html.match(/flex-auto/gu)).toHaveLength(2);
		expect(html).toContain('shrink-0');
		expect(html).toContain('CLI Codex, Model gpt-6-astra, Reasoning high');
		expect(html).toContain('tabindex="0"');
	});

	test('compact can retain the reasoning label when its table column budgets for it', () => {
		const html = render({ ...full, compactReasoningLabel: true, variant: 'compact' });

		expect(html).toContain('>gpt-6-astra<');
		expect(html).toContain('>high<');
		expect(html).toContain('>Codex<');
		expect(html).toContain('px-0.5');
		expect(html).not.toContain('px-1.5');
	});

	test('compact does not cap the model below the column it was given', () => {
		const compact = render({ ...full, variant: 'compact' });

		expect(compact).not.toContain('max-w-48');
		expect(compact).not.toContain('min-w-[4.5rem]');
		expect(compact).not.toContain('min-w-16');
		expect(render(full)).toContain('max-w-48');
	});

	test('compact retains every available label when model is absent', () => {
		const modelLess = render({
			backend: 'direct',
			reasoningEffort: 'high',
			variant: 'compact',
		});
		const reasoningOnly = render({ reasoningEffort: 'high', variant: 'compact' });

		expect(modelLess).toContain('>Direct AI<');
		expect(modelLess).toContain('>high<');
		expect(modelLess).not.toContain('lucide-gauge');
		expect(reasoningOnly).toContain('>high<');
		expect(reasoningOnly).toContain('lucide-gauge');
		for (const html of [modelLess, reasoningOnly]) {
			expect(html).not.toContain('min-w-[4.5rem]');
			expect(html).not.toContain('min-w-16');
			expect(html).not.toContain('max-w-32');
		}
	});

	test('every segment is recoverable through the tooltip, not only the model', async () => {
		const source = await read('components', 'shared', 'ExecutionIdentityBadges.tsx');

		// A clipped backend must stay recoverable: a `title` gated on `item.kind === 'model'` leaves
		// two of the three segments no way back at all, and a native `title` on all three is
		// mouse-only. The whole identity — every segment, plus provider and hint — is one tooltip,
		// on both variants, whatever is clipped.
		expect(source).toContain('return withTooltip ? (');
		expect(source).not.toContain('hasHiddenDetails');

		// Default and compact reach it the same way; only their width floors differ.
		for (const props of [full, { ...full, variant: 'compact' }]) {
			const html = render(props);
			expect(html).toContain('tabindex="0"');
			expect(html).toContain('CLI Codex, Model gpt-6-astra, Reasoning high');
			// The mouse-only fallback is gone, not layered underneath.
			expect(html).not.toContain('title=');
		}
	});

	test('truncation takes characters off the head so the tail survives', async () => {
		const source = await read('components', 'shared', 'ExecutionIdentityBadges.tsx');

		// The model family at the start is the stable discriminator operators recognize. Ordinary
		// tail truncation preserves that prefix instead of spending the final width on a suffix.
		expect(source).toContain("const identityTruncateClass = 'truncate text-left'");
		expect(source).not.toContain('[direction:rtl]');
		expect(render(full)).toContain('truncate text-left');
		// The isolate keeps punctuation such as the hyphen in `glm-5.3` ordered correctly.
		expect(render(full)).toContain('<bdi dir="ltr">gpt-6-astra</bdi>');
	});

	test('machine identifiers render in font-mono', () => {
		const html = render(full);

		expect(html).toContain('font-mono font-semibold text-foreground');
		expect(html).toContain('font-mono font-medium text-muted-foreground');
	});

	test('tooltip details render machine values in font-mono', () => {
		const html = renderDetails({
			backend: 'native',
			model: 'glm-5.3',
			provider: 'zhipu',
			reasoningEffort: 'medium',
		});

		expect(html.match(/<dd class="min-w-0 break-all font-mono">/g)).toHaveLength(2);
		expect(html.match(/<dd class="min-w-0 break-all font-sans">/g)).toHaveLength(2);
		expect(html).toContain('>Native</dd>');
		expect(html).toContain('>Zhipu</dd>');
	});

	test('the Badge Lab has a specimen at the widths the component has to survive', async () => {
		const lab = (
			await Promise.all([
				read('pages', 'settings', 'ExecutionIdentityBadgeLabPage.tsx'),
				read('pages', 'settings', 'ExecutionIdentityConstrainedSpecimens.tsx'),
			])
		).join(String.fromCharCode(10));

		// The reason this shipped: every specimen rendered at its natural width, so the failing
		// case had no specimen and the lab could not fail.
		expect(lab).toContain('variant="compact"');
		for (const width of ['w-[240px]', 'w-[179px]', 'w-[120px]', 'w-[96px]']) {
			expect(lab).toContain(width);
		}
		expect(lab).not.toContain('representativeIdentities.slice');
	});

	test('Runs gives MODEL a real budget and the sub-rows follow it', async () => {
		const table = await read('pages', 'runs', 'UnifiedExecutionTable.tsx');
		const steps = await read('pages', 'runs', 'PipelineStepSubRows.tsx');

		// MODEL keeps a fixed 240px budget, enough for a full identity up to about
		// "claude-sonnet-5-5 · high"; longer text truncates per segment, with the tooltip (Jimmy #41062).
		expect(table).toContain('<col className="w-60" />');
		expect(table).toContain('<col className="w-36" />');
		expect(table).not.toContain('w-[23%]');
		expect(table).not.toContain('w-[20%]');
		expect(table).not.toContain('w-[17%]');
		expect(table).not.toContain('w-[24%]');
		expect(table).not.toContain('w-[14%]');
		// The sub-rows follow it by being rows of this table rather than by restating the colgroup
		// as `fr` units: seven `<td>` under seven `<col>`, nothing to restate.
		expect(steps).not.toContain('grid-cols-[');
		expect(await read('pages', 'runs', 'PipelineStepTableRows.tsx')).not.toContain(
			'grid-cols-[',
		);
	});

	test('stacked puts the CLI on its own line above model and reasoning', () => {
		const html = render({
			backend: 'claude-code',
			model: 'claude-opus-5-5',
			reasoningEffort: 'medium',
			variant: 'stacked',
		});

		// Jimmy #41178: the CLI label took the width that clipped model and reasoning.
		expect(html).toContain('flex-col');
		expect(html).toContain('>Claude Code<');
		expect(html).toContain('>claude-opus-5-5<');
		expect(html).toContain('>medium<');
		// One rule under the CLI line, one between model and reasoning, none before the model.
		expect(html.match(/border-t border-control-border/gu)).toHaveLength(1);
		expect(html.match(/border-l border-control-border/gu)).toHaveLength(1);
		const cliAt = html.indexOf('>Claude Code<');
		const rowAt = html.indexOf('border-t border-control-border');
		expect(cliAt).toBeLessThan(rowAt);
		expect(rowAt).toBeLessThan(html.indexOf('>claude-opus-5-5<'));
		expect(html).toContain('CLI Claude Code, Model claude-opus-5-5, Reasoning medium');
		expect(html).toContain('tabindex="0"');
	});

	test('stacked stays on one line when there is no CLI to stack', () => {
		const html = render({
			model: 'claude-opus-5-5',
			reasoningEffort: 'medium',
			variant: 'stacked',
		});

		expect(html).not.toContain('flex-col');
		expect(html).not.toContain('border-t border-control-border');
		expect(html).toContain('>claude-opus-5-5<');
	});

	test('the table cells that had a budget use a compact variant', async () => {
		// The Runs table cells stack the CLI above model and reasoning (Jimmy #41178). The mobile
		// sub-row card has no fixed budget and stays on one compact line.
		for (const file of [
			join('pages', 'runs', 'ActiveRunRow.tsx'),
			join('pages', 'runs', 'PipelineSessionRow.tsx'),
			join('pages', 'runs', 'PipelineStepTableRows.tsx'),
		]) {
			expect(await read(file)).toContain('variant="stacked"');
		}
		expect(await read('pages', 'runs', 'PipelineStepSubRows.tsx')).toContain(
			'variant="compact"',
		);
		// And the cell no longer caps itself below the column the colgroup already sized.
		expect(await read('pages', 'runs', 'ActiveRunRow.tsx')).not.toContain('max-w-[14rem]');
	});
});
