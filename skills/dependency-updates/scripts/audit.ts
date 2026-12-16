// Run the project's own audit and keep its findings. A package is called clean only when the audit
// completed; output this skill can't read is a failed audit, never an empty one.

import type { Runner } from './outdated.ts';

/** One advisory against one package. */
export interface AuditFinding {
	id: string;
	package: string;
	severity: string;
	title: string;
}

/** How the audit went. */
export interface AuditResult {
	command: string;
	detail?: string;
	exitCode?: number;
	findings: AuditFinding[];
	status: 'completed' | 'failed' | 'unavailable';
}

/**
 * The project's audit command: its `audit:dependencies` script when it has one (so its accepted
 * advisories stay ignored), otherwise `bun audit`, each asked for JSON.
 * @param scripts The project's package.json scripts.
 * @returns The command to run.
 */
export function auditCommand(scripts: Record<string, unknown>): string[] {
	return typeof scripts['audit:dependencies'] === 'string'
		? ['bun', 'run', 'audit:dependencies', '--json']
		: ['bun', 'audit', '--json'];
}

function advisoryId(advisory: Record<string, unknown>): string {
	const url = typeof advisory.url === 'string' ? advisory.url : '';
	const ghsa = /GHSA-[0-9a-z-]+/i.exec(url)?.[0];
	return ghsa ?? String(advisory.id ?? 'unknown');
}

/**
 * Parse `bun audit --json`: an object mapping each package to its advisories.
 * @param stdout The command's standard output.
 * @returns The findings, or undefined when the output isn't that shape.
 */
export function parseAuditJson(stdout: string): AuditFinding[] | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return undefined;
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
	const findings: AuditFinding[] = [];
	for (const [pkg, advisories] of Object.entries(parsed)) {
		if (!Array.isArray(advisories)) return undefined;
		for (const advisory of advisories as Record<string, unknown>[]) {
			if (typeof advisory?.severity !== 'string' || typeof advisory.title !== 'string') {
				return undefined;
			}
			const id = advisoryId(advisory);
			findings.push({ id, package: pkg, severity: advisory.severity, title: advisory.title });
		}
	}
	return findings;
}

/**
 * Run the audit and read its result.
 * @param run The command runner.
 * @param dir The project root.
 * @param scripts The project's package.json scripts.
 * @returns The status, findings and the command that produced them.
 */
export function runAudit(run: Runner, dir: string, scripts: Record<string, unknown>): AuditResult {
	const cmd = auditCommand(scripts);
	const command = cmd.join(' ');
	const result = run(cmd, dir);
	if (result.code === 127) {
		return {
			command,
			detail: result.stderr.trim() || 'the command could not start',
			findings: [],
			status: 'unavailable',
		};
	}
	const findings = parseAuditJson(result.stdout.trim());
	if (findings === undefined) {
		const detail = 'its output was not the advisory JSON this skill reads';
		return { command, detail, exitCode: result.code, findings: [], status: 'failed' };
	}
	if (findings.length === 0 && result.code !== 0) {
		const detail = 'it exited non-zero with no advisories listed';
		return { command, detail, exitCode: result.code, findings, status: 'failed' };
	}
	return { command, exitCode: result.code, findings, status: 'completed' };
}
