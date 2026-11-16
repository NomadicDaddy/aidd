import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../..');
const FRONTEND_ROOT = join(ROOT, 'frontend');

interface RenderedSurfaces {
	command: string;
	featureMono: string;
	featureNotes: string;
	featureRich: string;
	featureText: string;
	invocations: string;
	leaderboard: string;
	notFound: string;
}

function renderSurfaces(): RenderedSurfaces {
	const script = String.raw`
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { NotFoundPage } from './src/pages/notFound/NotFoundPage.tsx';
import { FeatureListSection, FeatureTextSection } from './src/pages/projects/detail/FeatureDetailSections.tsx';
import { RunCommandBlock } from './src/components/shared/run-detail/runDetailParts.tsx';
import { InvocationsTable } from './src/pages/telemetry/InvocationsTable.tsx';
import { LeaderboardCard } from './src/pages/telemetry/LeaderboardCard.tsx';

const resourceName = 'AGENT_TOOL_SANDBOX+' + 'ARCHITECTURE+'.repeat(42);
const resourceId = 'audit-' + 'unbroken-key-'.repeat(42);
const pathname = '/' + 'unbroken-path-segment'.repeat(7);
const command = 'bun run start -- --project-dir D:\\applications\\' + 'unbroken-folder'.repeat(12);
const specToken = '([System.Security.Cryptography.ECDsa]::Create([System.Security.Cryptography.ECCurve+NamedCurves]::nistP256).ExportECPrivateKeyPem())';

const row = {
	avgDurationMs: 1000,
	completed: 1,
	failed: 0,
	flagged: 0,
	killed: 0,
	lastUsedAt: 1700000000000,
	nested: 0,
	noWork: 0,
	resourceId,
	resourceName,
	resourceType: 'skill',
	running: 0,
	stopped: 0,
	topLevel: 1,
	total: 1,
	warnings: 0,
};

const invocation = {
	argsPresent: false,
	backend: null,
	completedAt: 1700000001000,
	durationMs: 1000,
	errorMessage: null,
	exitCode: 0,
	id: 'invocation-long-machine-string',
	model: null,
	parentInvocationId: null,
	parentResourceId: null,
	parentResourceName: null,
	parentResourceType: null,
	projectName: 'D:\\applications\\' + 'long-project-name'.repeat(20),
	projectPath: 'D:\\applications\\demo',
	resourceId,
	resourceName,
	resourceType: 'skill',
	runExitCode: null,
	runId: null,
	runStatus: null,
	runStopReason: null,
	runSummary: null,
	sessionId: null,
	source: 'web',
	startedAt: 1700000000000,
	status: 'completed',
};

function render(element) {
	return renderToStaticMarkup(createElement(MemoryRouter, null, element));
}

console.log(JSON.stringify({
	command: render(createElement(RunCommandBlock, {
		command: { args: [], display: command, source: 'exact' },
		runId: 'run-machine-string',
	})),
	featureNotes: render(createElement(FeatureListSection, {
		items: [['The proposed ', 'check:hooks', ' gate was dropped; 0 */12 * * * stays literal.'].join(String.fromCharCode(96))],
		mono: false,
		title: 'Notes',
	})),
	featureMono: render(createElement(FeatureListSection, {
		items: ['frontend/src/' + String.fromCharCode(96) + 'raw' + String.fromCharCode(96) + '.ts'],
		title: 'Affected files',
	})),
	featureRich: render(createElement(FeatureTextSection, {
		children: ['1. Run ', 'bun run test', ' first.\n2. Schedule 0 */12 * * * every day.\n\nVerified: ', 'a*b*c', ' kept.'].join(String.fromCharCode(96)),
		title: 'Spec',
	})),
	featureText: render(createElement(FeatureTextSection, { children: '1. Run ' + specToken, title: 'Spec' })),
	invocations: render(createElement(InvocationsTable, { invocations: [invocation] })),
	leaderboard: render(createElement(LeaderboardCard, { rows: [row] })),
	notFound: renderToStaticMarkup(createElement(
		MemoryRouter,
		{ initialEntries: [pathname] },
		createElement(NotFoundPage),
	)),
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as RenderedSurfaces;
}

const rendered = renderSurfaces();

describe('machine strings stay inside the surface that owns them', () => {
	test('the shared primitives declare the two containment policies', async () => {
		const typography = await readFile(
			join(FRONTEND_ROOT, 'src', 'lib', 'typography.ts'),
			'utf8',
		);

		expect(typography).toContain(
			"export const machineLabelClass = 'block max-w-full min-w-0 truncate'",
		);
		expect(typography).toContain(
			"export const machineTextBreakClass = 'break-words [overflow-wrap:anywhere]'",
		);
		expect(typography).toContain('Callers that shorten the value must put its full text');
		expect(typography).toContain('character-level breaking keeps every character inside');
	});

	test('long telemetry labels render bounded with their full values recoverable', () => {
		for (const markup of [rendered.leaderboard, rendered.invocations]) {
			expect(markup).toContain('block max-w-full min-w-0 truncate');
			expect(markup).toContain('title="AGENT_TOOL_SANDBOX+ARCHITECTURE+');
		}
		expect(rendered.leaderboard).toContain('grid-cols-[minmax(0,1fr)]');
		expect(rendered.invocations).toContain('min-w-[64rem] table-fixed');
	});

	test('long paths and commands prefer boundaries before breaking unbroken tokens', () => {
		expect(rendered.notFound).toContain('break-words [overflow-wrap:anywhere]');
		expect(rendered.notFound).toContain('unbroken-path-segment'.repeat(7));
		expect(rendered.command).toContain('break-words [overflow-wrap:anywhere]');
		expect(rendered.command).toContain('unbroken-folder'.repeat(12));
		expect(rendered.featureText).toContain('whitespace-pre-wrap');
		expect(rendered.featureText).toContain('break-words [overflow-wrap:anywhere]');
		expect(rendered.featureText).toContain('ExportECPrivateKeyPem()');
	});

	test('feature read prose shares the edit textareas 46ch measure', () => {
		// Changed by decision: remediation-20261105-project-feature-editor-design-sweep-p2
		expect(rendered.featureText).toContain('max-w-[46ch]');
		expect(rendered.featureText).toContain('p-3 text-sm');
		// Notes rows hold the same measure (remediation-20261105-feature-text-section-design-sweep).
		expect(rendered.featureNotes).toContain('max-w-[46ch]');
	});

	test('feature text sets backtick spans in mono and splits steps, without other markdown', () => {
		// remediation-20261105-feature-text-section-design-sweep criterion 2. Only backtick spans
		// become code: a cron string outside backticks must stay literal, never emphasis.
		expect(rendered.featureRich.match(/<code /g)).toHaveLength(2);
		expect(rendered.featureRich).toContain('>bun run test</code>');
		expect(rendered.featureRich).toContain('>a*b*c</code>');
		expect(rendered.featureRich).not.toContain('`');
		expect(rendered.featureRich).toContain('0 */12 * * * every day.');
		expect(rendered.featureRich).not.toContain('<em>');
		expect(rendered.featureRich.match(/<p>/g)).toHaveLength(3);
		expect(rendered.featureRich).toContain('whitespace-pre-wrap');
	});

	test('prose Notes rows set backtick spans in mono too, and the mono rows stay as written', () => {
		// remediation-20261116-feature-notes-render-backtick-spans criterion 1.
		expect(rendered.featureNotes.match(/<code /g)).toHaveLength(1);
		expect(rendered.featureNotes).toContain('>check:hooks</code>');
		expect(rendered.featureNotes).not.toContain('`');
		expect(rendered.featureNotes).toContain('0 */12 * * * stays literal.');
		expect(rendered.featureNotes).not.toContain('<em>');
		expect(rendered.featureNotes).toContain('max-w-[46ch]');
		// A note's unbroken sha256 crossed the row's right edge (x 666 against 592 at 1440x900).
		expect(rendered.featureNotes).toContain('break-words [overflow-wrap:anywhere]');
		expect(rendered.featureMono).not.toContain('<code');
		expect(rendered.featureMono).toContain('frontend/src/`raw`.ts');
	});
});
