// Render the dependency-updates report.

import type { AuditResult } from './audit.ts';
import type { Candidate } from './classify.ts';
import type { CheckResult, CommitOutcome } from './validate.ts';

/** What an apply did, for the report. */
export interface ApplyReport {
	checks: CheckResult[];
	collision?: string[];
	commit?: CommitOutcome;
	/** True when the apply refused because a held package does not resolve its held version. */
	heldDrift?: boolean;
	installCode?: number;
	message: string;
	mismatches: string[];
	written: string[];
}

/** Everything the report shows. */
export interface ReportInput {
	apply?: ApplyReport;
	audit: AuditResult;
	candidates: Candidate[];
	configPath: string;
	date: string;
	exactPins: boolean;
	holdMismatches: string[];
	includeMajor: boolean;
	project: string;
}

function cell(text: string | undefined): string {
	return (text ?? '').replaceAll('|', String.raw`\|`);
}

function table(header: string[], rows: string[][]): string[] {
	if (rows.length === 0) return ['None.'];
	return [
		`| ${header.join(' | ')} |`,
		`| ${header.map(() => '---').join(' | ')} |`,
		...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
	];
}

function section(title: string, body: string[]): string[] {
	return ['', `## ${title}`, '', ...body];
}

function candidateSections(candidates: Candidate[]): string[] {
	const pick = (status: Candidate['status']): Candidate[] =>
		candidates.filter((candidate) => candidate.status === status);
	const where = (c: Candidate): string[] => [c.name, c.manifestPath, c.spec, c.resolved];
	return [
		...section(
			'Proposed updates',
			table(
				['Package', 'Manifest', 'Spec', 'Resolved', 'Target', 'Level', 'New spec'],
				pick('update').map((c) => [
					...where(c),
					c.target ?? '',
					c.level ?? '',
					c.newSpec ?? '',
				]),
			),
		),
		...section(
			'Held',
			table(
				['Package', 'Manifest', 'Spec', 'Resolved', 'Hold'],
				pick('held').map((c) => [...where(c), c.reason ?? '']),
			),
		),
		...section(
			'Major updates skipped',
			table(
				['Package', 'Manifest', 'Spec', 'Resolved', 'Newest major', 'Taken instead'],
				candidates
					.filter((c) => c.skippedMajor !== undefined)
					.map((c) => [...where(c), c.skippedMajor ?? '', c.target ?? 'nothing']),
			),
		),
		...section(
			'Not changed',
			table(
				['Package', 'Manifest', 'Spec', 'Resolved', 'Why'],
				pick('not-changed').map((c) => [...where(c), c.reason ?? '']),
			),
		),
	];
}

function auditLine(audit: AuditResult): string {
	const exit = audit.exitCode === undefined ? '' : `, exit ${audit.exitCode}`;
	switch (audit.status) {
		case 'completed':
			return audit.findings.length === 0
				? `**Audit completed, none found** (\`${audit.command}\`${exit}).`
				: `**Audit completed, ${audit.findings.length} ${audit.findings.length === 1 ? 'finding' : 'findings'}** (\`${audit.command}\`${exit}).`;
		case 'failed':
			return `**Audit failed** (\`${audit.command}\`${exit}): ${audit.detail ?? ''}. No package is called clean.`;
		default:
			return `**Audit unavailable** (\`${audit.command}\`): ${audit.detail ?? ''}. No package is called clean.`;
	}
}

function applySection(apply: ApplyReport): string[] {
	if (apply.heldDrift === true) {
		return section('Apply', [
			'**Refused, nothing written:** a held package does not resolve the version it is held at (see Hold mismatches). Settle that first.',
		]);
	}
	if (apply.collision !== undefined) {
		return section('Apply', [
			`**Refused, nothing written:** these files the apply would write were already modified: ${apply.collision.join(', ')}.`,
		]);
	}
	const commit = apply.commit;
	const review =
		commit?.hookChanged === undefined
			? ''
			: ` **Review it:** the project's commit hooks changed ${commit.hookChanged.join(', ')} from the verified bytes.`;
	const outcome = commit?.committed
		? `**Committed** as ${commit.sha ?? 'HEAD'}.${review}`
		: `**Not committed:** ${commit?.reason ?? 'nothing to commit'}. The bump stays in the tree; nothing was reverted. Recommended message:`;
	return section('Apply', [
		`- Written: ${apply.written.join(', ') || 'nothing'}`,
		`- \`bun install\` exit: ${apply.installCode ?? 'not run'}`,
		`- Resolutions: ${apply.mismatches.length === 0 ? 'every bump reached its target and every hold kept its version' : apply.mismatches.join('; ')}`,
		'',
		...table(
			['Check', 'Command', 'Outcome'],
			apply.checks.map((check) => [
				check.name,
				`\`${check.command}\``,
				`${check.outcome}${check.exitCode === undefined ? '' : ` (exit ${check.exitCode})`}`,
			]),
		),
		'',
		outcome,
		...(commit?.committed ? [] : ['', '```', apply.message.trimEnd(), '```']),
	]);
}

/**
 * Render the report.
 * @param input The plan, audit and any apply outcome.
 * @returns The report's Markdown.
 */
export function renderReport(input: ReportInput): string {
	const lines = [
		`# Dependency updates: ${input.project} (${input.date})`,
		'',
		`- **Mode:** ${input.apply === undefined ? 'dry run; no manifest or lockfile was changed' : 'apply'}`,
		`- **Pin policy:** ${input.exactPins ? 'exact versions (`spernakit_version` is set)' : 'each spec keeps its own style'}`,
		`- **Majors:** ${input.includeMajor ? 'included (`--include-major`)' : 'listed and skipped'}`,
		`- **Holds from:** \`${input.configPath}\` and this run's \`--skip\``,
		...candidateSections(input.candidates),
		...section(
			'Hold mismatches',
			input.holdMismatches.length === 0
				? ['None: every held package resolves the version it is held at.']
				: input.holdMismatches.map((line) => `- **${line}.**`),
		),
		...section('Audit', [
			auditLine(input.audit),
			...(input.audit.findings.length === 0
				? []
				: [
						'',
						...table(
							['Package', 'Severity', 'Advisory', 'Title'],
							input.audit.findings.map((f) => [f.package, f.severity, f.id, f.title]),
						),
					]),
		]),
		...(input.apply === undefined ? [] : applySection(input.apply)),
	];
	return `${lines.join('\n')}\n`;
}
