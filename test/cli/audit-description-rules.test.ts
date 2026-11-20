import { describe, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { createModeHandler } from '../../cli/src/modes/factory.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { testTempDir } from '../_helpers/temp.ts';

const repoRoot = join(import.meta.dir, '..', '..');

const evidenceMarker =
	/Verified:|file:line|\bevidence\b|\bgrep\b|\brg\b|\bsearch(?:ed|ing)?\b|\bmeasured\b/i;

/**
 * A description rule tells the agent what to put in a finding's description. It excludes a
 * Verified: line when it is verbatim-only, or when it names the description's contents and
 * never mentions evidence the report parser can accept.
 */
function descriptionRulesExcludingVerified(markdown: string): string[] {
	const lines = markdown.split(/\r?\n/);
	const failures: string[] = [];
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? '';
		if (!isDescriptionAssignment(line)) continue;
		const rule = collectRule(lines, index);
		const verbatimOnly = /\bverbatim\b/i.test(rule) && !/Verified:/.test(rule);
		const evidenceFree = !evidenceMarker.test(rule);
		if (verbatimOnly || evidenceFree) failures.push(rule.trim());
	}
	return failures;
}

function isDescriptionAssignment(line: string): boolean {
	return (
		/`description`\s*(?:MUST\b|must\b|:|\bcarries\b|\bis\b)/.test(line) ||
		/"description"\s*:/.test(line)
	);
}

function collectRule(lines: readonly string[], start: number): string {
	const first = lines[start] ?? '';
	const indent = /^(\s*)/.exec(first)?.[1]?.length ?? 0;
	const parts = [first.trim()];
	for (let index = start + 1; index < lines.length; index++) {
		const line = lines[index] ?? '';
		if (line.trim() === '') break;
		if (/^#{1,6}\s/.test(line)) break;
		const lineIndent = /^(\s*)/.exec(line)?.[1]?.length ?? 0;
		const isNewBullet = /^\s*[-*]\s/.test(line) && lineIndent <= indent;
		if (isNewBullet) break;
		if (/^\s*"description"\s*:/.test(line) || /^`description`/.test(line.trim())) break;
		parts.push(line.trim());
	}
	return parts.join(' ');
}

function section(markdown: string, startHeading: string, endHeading: string): string {
	const start = markdown.indexOf(startHeading);
	const end = markdown.indexOf(endHeading, start + startHeading.length);
	if (start < 0 || end < 0) {
		throw new Error(`Missing section ${startHeading} .. ${endHeading}`);
	}
	return markdown.slice(start, end);
}

const config: ResolvedConfig = {
	cli: 'native',
	dirtyTreeThreshold: 50,
	idleNudgeTimeoutSeconds: 600,
	idleTimeoutSeconds: 900,
	maxConsecutiveTimeoutRetries: 2,
	maxIterations: 10,
	noClean: false,
	noWorkBackoffMs: 0,
	preflightDoctor: false,
	quitOnAbort: 0,
	rateLimitBackoffSeconds: 300,
	rateLimitBufferSeconds: 60,
	reasoningEffort: 'low',
	timeoutSeconds: 3600,
	web: defaultWebConfig,
};

const invariant = 'A user can read only records in their own workspace.';

const searchEvidence =
	'Verified: rg searched backend/src/**/*.ts for workspaceId and returned 0 matches; the same search for createApp returned 4 matches in backend/src/server.ts.';

const lineEvidence =
	'Verified: backend/src/routes/items.ts:42 accepts the write with no workspace check.';

describe('audit definition description rules', () => {
	test('rejects a verbatim-only or evidence-free description rule', () => {
		expect(
			descriptionRulesExcludingVerified(
				'- `description`: The invariant that is not upheld, verbatim from `assertions.md`\n',
			),
		).toEqual([
			'- `description`: The invariant that is not upheld, verbatim from `assertions.md`',
		]);
		expect(
			descriptionRulesExcludingVerified('- `description`: a one-line summary of the issue\n'),
		).toEqual(['- `description`: a one-line summary of the issue']);
		expect(
			descriptionRulesExcludingVerified(
				'- `description`: the invariant text, plus a `Verified:` line citing the `file:line` read\n',
			),
		).toEqual([]);
	});

	test('every audit definition can carry a Verified line in its description rule', async () => {
		const auditsDir = join(repoRoot, 'audits');
		const names = (await readdir(auditsDir)).filter((name) => name.endsWith('.md')).sort();
		const failures: string[] = [];
		for (const name of names) {
			const text = await readFile(join(auditsDir, name), 'utf8');
			for (const rule of descriptionRulesExcludingVerified(text)) {
				failures.push(`${name}: ${rule}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test('ASSERTIONS template, report template, and checklist agree on Verified', async () => {
		const text = await readFile(join(repoRoot, 'audits', 'ASSERTIONS.md'), 'utf8');
		const finding = section(text, '## Finding Template', '## Report Template');
		const report = section(text, '## Report Template', '## Deliverables & Success Criteria');
		const checklist = section(text, '## Audit Checklist', '## Spernakit Applicability');
		const success = section(text, '### Success Criteria', '## Usage Notes');
		for (const part of [finding, report, checklist, success]) {
			expect(part).toContain('Verified:');
			expect(part.toLowerCase()).not.toContain('verbatim');
		}
		expect(finding).toContain('file:line');
		expect(finding).toContain('known-positive control');
		expect(finding).toContain(searchEvidence);
		expect(finding).toContain(lineEvidence);
	});
});

describe('ASSERTIONS report acceptance', () => {
	test('accepts a template-shaped report for a project that has assertions.md', async () => {
		const projectDir = await testTempDir('aidd-assertions-audit-');
		await mkdir(join(projectDir, '.aidd'), { recursive: true });
		await writeFile(
			join(projectDir, '.aidd', 'assertions.md'),
			`# Assertions\n\n- ${invariant}\n`,
		);
		const store = new FileAiddStore(projectDir);
		const mode = createModeHandler(
			resolveRunPlan(
				parseArgs([
					'--project-dir',
					projectDir,
					'--cli',
					'native',
					'--audit',
					'ASSERTIONS',
				]),
				config,
			),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				selectedWork: { description: 'Run ASSERTIONS audit', id: 'ASSERTIONS' },
				transcript: '',
				structuredResult: {
					auditFindings: [
						{
							affectedFiles: ['backend/src/routes/items.ts'],
							description: `${invariant}\n${lineEvidence}`,
							severity: 'High',
							spec: 'Reject a write that names another workspace.',
							title: 'Workspace write has no check',
						},
						{
							affectedFiles: ['backend/src/server.ts'],
							description: `${invariant}\n${searchEvidence}`,
							severity: 'High',
							spec: 'Add the workspace guard on the write path.',
							title: 'Workspace id is absent from the backend',
						},
					],
					auditName: 'ASSERTIONS',
					reportMarkdown: '# ASSERTIONS Audit Report\n\nTwo findings.',
				},
			},
		);

		expect(result.complete).toBe(true);
		expect(result.artifacts?.completedAudits).toEqual(['ASSERTIONS']);
		expect(result.artifacts?.invalidAuditReports).toEqual([]);
		const reports = await store.listAuditReports();
		expect(reports.some((report) => report.startsWith('ASSERTIONS-'))).toBe(true);
		const featureDirs = await readdir(join(projectDir, '.aidd', 'features'));
		expect(featureDirs).toHaveLength(2);
		for (const featureDir of featureDirs) {
			const feature = JSON.parse(
				await readFile(
					join(projectDir, '.aidd', 'features', featureDir, 'feature.json'),
					'utf8',
				),
			) as { description?: string };
			expect(feature.description).toContain(invariant);
			expect(feature.description).toContain('Verified:');
		}
	});

	test('rejects the verbatim-only description the old template required', async () => {
		const projectDir = await testTempDir('aidd-assertions-verbatim-');
		await mkdir(join(projectDir, '.aidd'), { recursive: true });
		await writeFile(
			join(projectDir, '.aidd', 'assertions.md'),
			`# Assertions\n\n- ${invariant}\n`,
		);
		const store = new FileAiddStore(projectDir);
		const mode = createModeHandler(
			resolveRunPlan(
				parseArgs([
					'--project-dir',
					projectDir,
					'--cli',
					'native',
					'--audit',
					'ASSERTIONS',
				]),
				config,
			),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				selectedWork: { description: 'Run ASSERTIONS audit', id: 'ASSERTIONS' },
				transcript: '',
				structuredResult: {
					auditFindings: [
						{
							affectedFiles: ['.aidd/assertions.md'],
							description: invariant,
							severity: 'High',
							spec: 'Add the missing guard.',
							title: 'Invariant copied with no evidence line',
						},
					],
					auditName: 'ASSERTIONS',
					reportMarkdown: '# ASSERTIONS Audit Report\n\nOne finding.',
				},
			},
		);

		expect(result.complete).toBe(false);
		expect(result.artifacts?.completedAudits).toEqual([]);
		expect(result.artifacts?.invalidAuditReports).toHaveLength(1);
		const invalid = result.artifacts?.invalidAuditReports as { reason: string }[];
		expect(invalid[0]?.reason).toContain(
			'description lacks a non-empty Verified: evidence line',
		);
		expect(await store.listAuditReports()).toEqual([]);
	});
});
