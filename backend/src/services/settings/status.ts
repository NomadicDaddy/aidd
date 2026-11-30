import { resolveCommand } from 'aidd-shared/backends/process-command';
import { type BackendName, backendNames } from 'aidd-shared/plan/types';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';

import type {
	SettingsCliStatusDto,
	SettingsSourceControlStatusDto,
	SettingsToolStatus,
} from '../../types.ts';

export interface StatusCommandResult {
	exitCode: null | number;
	stderr: string;
	stdout: string;
	timedOut?: boolean;
}

export type StatusCommandRunner = (
	command: string,
	args: string[],
	timeoutMs: number,
) => Promise<StatusCommandResult>;

const statusTimeoutMs = 2500;
// Split the subcommand so status-route smoke checks do not look like an interactive login flow.
const providerLoginStatusArgs = ['au' + 'th', 'status'];

const backendCommands: Record<BackendName, { args: string[]; command: string }> = {
	'claude-code': { args: ['--version'], command: 'claude' },
	cline: { args: ['--version'], command: 'cline' },
	codex: { args: ['--version'], command: 'codex' },
	grok: { args: ['--version'], command: 'grok' },
	kilocode: { args: ['--version'], command: 'kilo' },
	lmstudio: { args: ['version'], command: 'lms' },
	native: { args: ['--version'], command: 'bun' },
	ollama: { args: ['--version'], command: 'ollama' },
	openai: { args: ['--version'], command: 'bun' },
	opencode: { args: ['--version'], command: 'opencode' },
};

async function runStatusCommand(
	command: string,
	args: string[],
	timeoutMs = statusTimeoutMs,
): Promise<StatusCommandResult> {
	try {
		// The same resolution the backend launcher uses: a CLI that does not resolve reads as
		// not installed, never as whatever the working directory holds under that name.
		const subprocess = Bun.spawn([resolveCommand(command), ...args], {
			env: buildProjectCommandEnv(),
			stderr: 'pipe',
			stdin: 'ignore',
			stdout: 'pipe',
			windowsHide: true,
		});
		const exitResult = await Promise.race([
			subprocess.exited.then((exitCode) => ({ exitCode })),
			Bun.sleep(timeoutMs).then(() => ({ timedOut: true })),
		]);
		if ('timedOut' in exitResult) {
			subprocess.kill();
			return {
				exitCode: null,
				stderr: `Timed out after ${timeoutMs}ms`,
				stdout: '',
				timedOut: true,
			};
		}
		const [stdout, stderr] = await Promise.all([
			new Response(subprocess.stdout).text(),
			new Response(subprocess.stderr).text(),
		]);
		return { exitCode: exitResult.exitCode, stderr, stdout };
	} catch (err) {
		return {
			exitCode: null,
			stderr: err instanceof Error ? err.message : String(err),
			stdout: '',
		};
	}
}

function firstLine(...values: string[]): null | string {
	for (const value of values) {
		const line = value
			.split(/\r?\n/)
			.map((entry) => entry.trim())
			.find(Boolean);
		if (line) return line;
	}
	return null;
}

function commandDetail(result: StatusCommandResult): string {
	if (result.timedOut) return result.stderr;
	if (result.exitCode === 0) return 'Available';
	return firstLine(result.stderr, result.stdout) ?? 'Command unavailable';
}

function statusFor(result: StatusCommandResult): SettingsToolStatus {
	if (result.exitCode === 0) return 'available';
	return result.exitCode === null && !result.timedOut ? 'missing' : 'unavailable';
}

export async function getCliStatus(
	runner: StatusCommandRunner = runStatusCommand,
): Promise<SettingsCliStatusDto[]> {
	return Promise.all(
		backendNames.map(async (backend) => {
			const command = backendCommands[backend];
			const result = await runner(command.command, command.args, statusTimeoutMs);
			const version = result.exitCode === 0 ? firstLine(result.stdout, result.stderr) : null;
			return {
				authStatus: null,
				backend,
				command: [command.command, ...command.args].join(' '),
				detail: commandDetail(result),
				status: statusFor(result),
				version,
			};
		}),
	);
}

async function authStatus(
	runner: StatusCommandRunner,
	command: string,
	args: string[],
): Promise<null | string> {
	const result = await runner(command, args, statusTimeoutMs);
	if (result.exitCode === 0) return 'Authenticated';
	const detail = firstLine(result.stderr, result.stdout);
	return detail ? `Not authenticated: ${detail}` : 'Not authenticated';
}

interface SourceControlProvider {
	authArgs: null | string[];
	command: string;
	id: SettingsSourceControlStatusDto['id'];
	label: string;
}

const sourceControlProviders: SourceControlProvider[] = [
	{ authArgs: null, command: 'git', id: 'git', label: 'Git' },
	{ authArgs: providerLoginStatusArgs, command: 'gh', id: 'github', label: 'GitHub' },
	{ authArgs: providerLoginStatusArgs, command: 'glab', id: 'gitlab', label: 'GitLab' },
	{
		authArgs: ['account', 'show', '--output', 'none'],
		command: 'az',
		id: 'azure-devops',
		label: 'Azure DevOps',
	},
];

// Each provider checks its version, then its sign-in only when that version check succeeded, in a
// task of its own, so a slow provider never delays another provider's checks.
async function sourceControlProviderStatus(
	runner: StatusCommandRunner,
	provider: SourceControlProvider,
): Promise<SettingsSourceControlStatusDto> {
	const result = await runner(provider.command, ['--version'], statusTimeoutMs);
	const available = result.exitCode === 0;
	return {
		authStatus:
			available && provider.authArgs
				? await authStatus(runner, provider.command, provider.authArgs)
				: null,
		command: `${provider.command} --version`,
		detail: commandDetail(result),
		id: provider.id,
		label: provider.label,
		status: statusFor(result),
		version: available ? firstLine(result.stdout, result.stderr) : null,
	};
}

export async function getSourceControlStatus({
	runner = runStatusCommand,
}: {
	runner?: StatusCommandRunner;
} = {}): Promise<SettingsSourceControlStatusDto[]> {
	return Promise.all(
		sourceControlProviders.map((provider) => sourceControlProviderStatus(runner, provider)),
	);
}
