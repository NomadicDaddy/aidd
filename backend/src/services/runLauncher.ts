import type { ResolvedTriumvirateConfig } from 'aidd-shared/config';

import { parseArgs, type ParsedArgs } from 'aidd-shared/args/parse';
import { ArgsError } from 'aidd-shared/args/validate';
import { type BackendName, requireBackendName } from 'aidd-shared/plan/types';
import { access } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { RunLaunchRequest, WebRunMode } from '../types.ts';

import { normalizeAuditName, normalizeAuditNames } from './audit/auditHelpers.ts';
import { HttpError } from './errors.ts';
import { tokenizeExtraArgs } from './run/extraArgs.ts';
import { holdArgs, type RunHold } from './run/launchHold.ts';

export interface LaunchCommand {
	args: string[];
	entrypoint: string;
	/**
	 * Program tokens that precede the run flags in `args`. The Windows detached launcher reuses
	 * these to invoke the same program as the relauncher:
	 * `[...launcherPrefix, '--detached-spawn', payload]`.
	 */
	launcherPrefix: string[];
	/** `args` as the CLI will read them. */
	parsed: ParsedArgs;
	projectName: string;
}

export interface LaunchDefaults {
	backend: BackendName;
	model?: string | undefined;
	reasoningEffort?: string | undefined;
	triumvirate?: ResolvedTriumvirateConfig | undefined;
}

function addOptionalFlag(args: string[], flag: string, value: number | string | undefined): void {
	if (value === undefined) return;
	args.push(flag, String(value));
}

function backendFlag(value: string | undefined): BackendName | undefined {
	if (value === undefined) return undefined;
	return requireBackendName(value);
}

function addModeArgs(args: string[], input: RunLaunchRequest, mode: WebRunMode): void {
	if (mode === 'triumvirate') {
		args.push('--triumvirate');
		return;
	}
	if (mode === 'director') {
		if (!input.directorFleetSummaryPath || !input.directorOutputPath) {
			throw new Error(
				'director mode requires directorFleetSummaryPath and directorOutputPath',
			);
		}
		args.push(
			'--director',
			'--fleet-summary',
			input.directorFleetSummaryPath,
			'--director-output',
			input.directorOutputPath,
		);
		if (input.directorContextPath) {
			args.push('--director-context', input.directorContextPath);
		}
		return;
	}
	if (mode === 'audit') {
		if (input.auditAll) {
			args.push('--audit-all');
			return;
		}
		if (!input.auditNames?.length) {
			throw new HttpError('Select at least one audit or explicitly choose all audits.', 400);
		}
		args.push('--audit', normalizeAuditNames(input.auditNames).join(','));
		return;
	}
	if (mode === 'todo') {
		args.push('--todo');
		return;
	}
	if (mode === 'directive') {
		args.push('--directive');
		return;
	}
	if (mode === 'validate' || input.validate) {
		args.push('--validate');
		return;
	}
	if (mode === 'interview' || input.interview) {
		args.push('--interview');
	}
}

export async function buildLaunchCommand(
	rootDir: string,
	input: RunLaunchRequest,
	defaults: BackendName | LaunchDefaults,
	// Not request fields: only the server sets them (run/launch.ts), the tools root for its own
	// no-project launch and the hold for a run that keeps its work for review.
	server: { hold?: RunHold | undefined; workspaceRoot?: string | undefined } = {},
): Promise<LaunchCommand> {
	// aidd ships as source, so a launch is always `bun <checkout>/cli/src/index.ts`.
	const entrypoint = join(rootDir, 'cli', 'src', 'index.ts');
	await access(entrypoint);
	const launcherPrefix = ['bun', entrypoint];
	const args = ['bun', entrypoint, '--project-dir', input.projectDir];
	const mode = input.mode ?? 'coding';
	const launchDefaults =
		typeof defaults === 'string' ? ({ backend: defaults } satisfies LaunchDefaults) : defaults;
	addModeArgs(args, input, mode);
	addOptionalFlag(args, '--cli', backendFlag(input.backend) ?? launchDefaults.backend);
	addOptionalFlag(args, '--model', input.model ?? launchDefaults.model);
	// Triumvirate role flags only belong on triumvirate launches. The settings-level
	// triumvirate config is a fallback for unfilled role fields, not a standing default —
	// without this gate every coding/audit/etc launch inherits --secondary-cli/--overseer-cli
	// flags from settings and the recorded command misrepresents the run.
	if (mode === 'triumvirate') {
		addOptionalFlag(
			args,
			'--secondary-cli',
			backendFlag(input.secondaryBackend) ?? launchDefaults.triumvirate?.secondaryCli,
		);
		addOptionalFlag(
			args,
			'--secondary-model',
			input.secondaryModel ?? launchDefaults.triumvirate?.secondaryModel,
		);
		addOptionalFlag(
			args,
			'--overseer-cli',
			backendFlag(input.overseerBackend) ?? launchDefaults.triumvirate?.overseerCli,
		);
		addOptionalFlag(
			args,
			'--overseer-model',
			input.overseerModel ?? launchDefaults.triumvirate?.overseerModel,
		);
		addOptionalFlag(
			args,
			'--exec-cli',
			backendFlag(input.execBackend) ?? launchDefaults.triumvirate?.execCli,
		);
		addOptionalFlag(
			args,
			'--exec-model',
			input.execModel ?? launchDefaults.triumvirate?.execModel,
		);
	}
	// Pinned explicitly (like --cli/--model) so the recorded command and the child agree
	// on effort by construction rather than by re-derivation.
	addOptionalFlag(
		args,
		'--reasoning-effort',
		input.reasoningEffort ?? launchDefaults.reasoningEffort,
	);
	// The web launch already applied provider rest to --cli above (or the person chose to run
	// anyway), so the CLI must not decide it again and refuse a backend the launch settled on.
	args.push('--ignore-rest');
	addOptionalFlag(args, '--max-iterations', input.maxIterations);
	addOptionalFlag(args, '--feature', input.feature);
	addOptionalFlag(args, '--filter-by', input.filterBy);
	addOptionalFlag(args, '--filter', input.filterValue);
	// Audit-findings sweep opt-in. The optional SOURCE is emitted as a positional after the
	// flag; when absent, the flag is followed by another `--`-prefixed launch flag (or nothing),
	// so the CLI's optional-operand parse never mis-consumes a later token.
	if (input.auditFindings) {
		args.push('--audit-findings');
		// The source is an audit name. Anything else would reach the CLI as a bare token after
		// --audit-findings, and one starting with -- would be parsed as a flag of its own, past the
		// protected-flag check that extraArgs gets.
		if (input.auditFindingsSource) args.push(normalizeAuditName(input.auditFindingsSource));
	}
	addOptionalFlag(args, '--spec', input.specFile);
	// Inline `--flag=value` here and for --skill-args below: both carry free-form text that often
	// starts with dashes, which the space-separated spelling parses as a missing value.
	if (input.prompt) args.push(`--prompt=${input.prompt}`);
	// A skill launch forwards its identity (not a pre-compiled prompt): the CLI compiles the
	// directive AND stages the skill's contract dependencies into the project's `.aidd/`.
	// --skill is mutually exclusive with --prompt (enforced by the CLI arg validator).
	if (input.skillId) {
		args.push('--skill', input.skillId);
		if (input.skillArgs) args.push(`--skill-args=${input.skillArgs}`);
		// State the execution intent rather than leaning on the CLI's default for a bare `--skill`.
		// That default is review-only, so an apply-changes step — which reaches here as simply the
		// absence of directiveReadonly — would arrive read-only and quietly do nothing.
		args.push('--skill-intent', input.directiveReadonly ? 'review-only' : 'apply-changes');
	}
	if (input.directiveReadonly) args.push('--directive-readonly');
	if (input.checkArtifacts) args.push('--check-artifacts');
	if (input.writeAllowlist && input.writeAllowlist.length > 0) {
		args.push('--write-allowlist', input.writeAllowlist.join(','));
	}
	if (input.initGitAfterScaffold) args.push('--init-git-after-scaffold');
	if (input.stopBeforeImplementation) args.push('--stop-before-implementation');
	if (input.simulation) args.push('--simulation');
	if (input.worktree) args.push('--worktree');
	args.push(...holdArgs(server.hold));
	addOptionalFlag(args, '--tools-root', server.workspaceRoot);
	// Appended last so user-supplied flags override the defaults assembled above
	// (the CLI arg parser is last-wins for repeated flags).
	if (input.extraArgs) {
		for (const token of tokenizeExtraArgs(input.extraArgs)) args.push(token);
	}
	// Use the child's actual parser before launchRun creates any row or transcript. Tokenizing
	// alone accepts bare audit names, unknown flags and missing values that cannot launch.
	let parsed: ParsedArgs;
	try {
		parsed = parseArgs(args.slice(2));
	} catch (err) {
		if (err instanceof ArgsError) throw new HttpError(err.message, 400);
		throw err;
	}
	return {
		args,
		entrypoint,
		launcherPrefix,
		parsed,
		projectName: basename(input.projectDir),
	};
}
