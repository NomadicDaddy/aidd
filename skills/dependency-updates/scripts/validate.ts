// The selected project's ordinary-change checks, run after install, and the commit they allow.

import type { Candidate } from './classify.ts';
import type { Runner } from './outdated.ts';

/** One check: a command to run, or a required check the project doesn't have. */
export interface Check {
	cmd?: string[];
	missing?: string;
	name: string;
}

/** A check's outcome. */
export interface CheckResult {
	command: string;
	exitCode?: number;
	name: string;
	outcome: 'failed' | 'missing' | 'passed';
}

// Script names that stand in for a fast gate when a project has no smoke:qc:fast (Alice #100484).
const EQUIVALENTS: { name: string; scripts: string[] }[] = [
	{ name: 'lint', scripts: ['lint'] },
	{ name: 'typecheck', scripts: ['typecheck', 'type-check', 'check:types'] },
	{ name: 'format', scripts: ['format:check', 'check:format', 'format-check'] },
];

function fastGate(has: (name: string) => boolean): Check[] {
	if (has('smoke:qc:fast')) return [{ cmd: ['bun', 'run', 'smoke:qc:fast'], name: 'fast gate' }];
	const found = EQUIVALENTS.map((check) => ({ ...check, script: check.scripts.find(has) }));
	if (found.every((check) => check.script !== undefined)) {
		return found.map((check) => ({
			cmd: ['bun', 'run', check.script ?? ''],
			name: check.name,
		}));
	}
	const absent = found.filter((check) => check.script === undefined).map((check) => check.name);
	const missing = `no smoke:qc:fast, and no ${absent.join(' or ')} script to stand in for it`;
	return [{ missing, name: 'fast gate' }];
}

/**
 * Resolve the checks from the project's own scripts, before anything is applied: `check-deps`
 * when present, then the fast gate (`smoke:qc:fast`, or lint, typecheck and format-check scripts
 * together) and the test script (`test`), both required. The script can't tell whether a fast gate
 * runs unit tests, so it always runs the test script, and it doesn't read prose instructions, so a
 * project without these scripts is unresolved and its bump is left uncommitted.
 * @param scripts The project's package.json scripts.
 * @returns The checks, in the order they run.
 */
export function resolveChecks(scripts: Record<string, unknown>): Check[] {
	const has = (name: string): boolean => typeof scripts[name] === 'string';
	const checks: Check[] = [];
	if (has('check-deps')) checks.push({ cmd: ['bun', 'run', 'check-deps'], name: 'check-deps' });
	checks.push(...fastGate(has));
	checks.push(
		has('test')
			? { cmd: ['bun', 'run', 'test'], name: 'tests' }
			: { missing: 'no test script; run its documented tests by hand', name: 'tests' },
	);
	return checks;
}

/**
 * Run every check, even after one fails, so the report shows them all.
 * @param run The command runner.
 * @param dir The project root.
 * @param checks The resolved checks.
 * @returns Each check's outcome.
 */
export function runChecks(run: Runner, dir: string, checks: Check[]): CheckResult[] {
	return checks.map((check) => {
		if (check.cmd === undefined) {
			return { command: check.missing ?? 'none', name: check.name, outcome: 'missing' };
		}
		const exitCode = run(check.cmd, dir).code;
		const outcome = exitCode === 0 ? 'passed' : 'failed';
		return { command: check.cmd.join(' '), exitCode, name: check.name, outcome };
	});
}

/**
 * The dedicated commit message.
 * @param updates The candidates applied.
 * @returns A `chore(deps):` message listing each bump.
 */
export function commitMessage(updates: Candidate[]): string {
	const names = new Set(updates.map((update) => update.name));
	const subject = `chore(deps): update ${names.size} ${names.size === 1 ? 'dependency' : 'dependencies'}`;
	const lines = updates.map(
		(update) =>
			`- ${update.name} ${update.resolved} -> ${update.target} (${update.level}, ${update.workspace})`,
	);
	return `${subject}\n\n${lines.join('\n')}\n`;
}

/** Why the apply did or didn't commit. */
export interface CommitOutcome {
	committed: boolean;
	/** Committed files the project's own commit hooks changed from what was verified. */
	hookChanged?: string[];
	reason?: string;
	sha?: string;
}

/** What the commit decision depends on. */
export interface CommitInput {
	checks: CheckResult[];
	files: string[];
	installCode: number;
	message: string;
	mismatches: string[];
	/** Committable files the checks rewrote after their resolutions were verified. */
	rewritten: string[];
	/** Paths the install or checks changed outside the update. */
	stray: string[];
	wasClean: boolean;
}

function blocker(input: CommitInput): string | undefined {
	if (!input.wasClean) return 'the tree had other changes before the apply';
	if (input.installCode !== 0) return `bun install exited ${input.installCode}`;
	if (input.mismatches.length > 0) return 'a resolution did not match its target or hold';
	if (input.rewritten.length > 0)
		return `the install or checks rewrote ${input.rewritten.join(', ')} after it was written or verified`;
	if (input.stray.length > 0)
		return `the checks changed files outside the update: ${input.stray.join(', ')}`;
	const bad = input.checks.find((check) => check.outcome !== 'passed');
	return bad === undefined ? undefined : `${bad.name} ${bad.outcome}`;
}

/**
 * Commit exactly the files the apply wrote, through the project's hooks, only when the tree was
 * clean before and every check passed. Otherwise leave the bump in the tree; nothing is reverted.
 * @param run The command runner.
 * @param dir The project root.
 * @param input The checks, mismatches, files and message.
 * @returns Whether it committed, and why not.
 */
export function commitIfAllowed(run: Runner, dir: string, input: CommitInput): CommitOutcome {
	const reason = blocker(input);
	if (reason !== undefined) return { committed: false, reason };
	// The blob each file should commit as, with the repository's own filters applied.
	const expected = input.files.map((file) =>
		run(['git', 'hash-object', '--', file], dir).stdout.trim(),
	);
	const add = run(['git', 'add', '--', ...input.files], dir);
	if (add.code !== 0) return { committed: false, reason: `git add failed: ${add.stderr.trim()}` };
	// The pathspec limits the commit to these files, whatever else is staged.
	const commit = run(['git', 'commit', '-q', '-m', input.message, '--', ...input.files], dir);
	if (commit.code !== 0) {
		const detail = `${commit.stdout}\n${commit.stderr}`.trim().split('\n').slice(-3).join(' ');
		return { committed: false, reason: `git commit failed: ${detail}` };
	}
	const sha = run(['git', 'rev-parse', '--short', 'HEAD'], dir).stdout.trim();
	// The project's own commit hooks run after the snapshot; report anything they changed.
	const hookChanged = input.files.filter(
		(file, index) =>
			run(['git', 'rev-parse', `HEAD:${file}`], dir).stdout.trim() !== expected[index],
	);
	return hookChanged.length === 0
		? { committed: true, sha }
		: { committed: true, hookChanged, sha };
}
