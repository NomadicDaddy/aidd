import { describe, expect, test } from 'bun:test';
import {
	getSourceControlStatus,
	type StatusCommandResult,
	type StatusCommandRunner,
} from '../../backend/src/services/settings/status.ts';

interface PendingCall {
	args: string[];
	key: string;
	resolve: (result: StatusCommandResult) => void;
	timeoutMs: number;
}

// Every command waits until the test resolves it by hand, so the order of the checks is observable.
function deferredRunner(): { calls: PendingCall[]; runner: StatusCommandRunner } {
	const calls: PendingCall[] = [];
	const runner: StatusCommandRunner = (command, args, timeoutMs) =>
		new Promise((resolve) => {
			calls.push({ args, key: [command, ...args].join(' '), resolve, timeoutMs });
		});
	return { calls, runner };
}

async function started(calls: PendingCall[], key: string): Promise<PendingCall> {
	for (let turn = 0; turn < 50; turn += 1) {
		const call = calls.find((entry) => entry.key === key);
		if (call) return call;
		await Bun.sleep(0);
	}
	throw new Error(`${key} never started`);
}

async function settle(): Promise<void> {
	for (let turn = 0; turn < 10; turn += 1) await Bun.sleep(0);
}

const ok = (stdout: string): StatusCommandResult => ({ exitCode: 0, stderr: '', stdout });
const signIns = ['gh auth status', 'glab auth status', 'az account show --output none'];

describe('getSourceControlStatus', () => {
	test('runs the three sign-in checks at once, each with its own arguments and outcome', async () => {
		const { calls, runner } = deferredRunner();
		const pending = getSourceControlStatus({ runner });
		for (const command of ['git', 'gh', 'glab', 'az']) {
			(await started(calls, `${command} --version`)).resolve(ok(`${command} version 1.0`));
		}
		const [gh, glab, az] = await Promise.all(signIns.map((key) => started(calls, key)));
		expect(calls.map((call) => call.key)).toEqual([
			'git --version',
			'gh --version',
			'glab --version',
			'az --version',
			...signIns,
		]);
		expect(gh?.args).toEqual(['auth', 'status']);
		expect(az?.args).toEqual(['account', 'show', '--output', 'none']);
		expect(calls.every((call) => call.timeoutMs === 2500)).toBe(true);

		az?.resolve(ok(''));
		glab?.resolve({ exitCode: 1, stderr: 'not logged in to gitlab.com', stdout: '' });
		gh?.resolve({ exitCode: 1, stderr: '', stdout: '' });
		const rows = await pending;
		expect(rows.map((row) => [row.id, row.authStatus])).toEqual([
			['git', null],
			['github', 'Not authenticated'],
			['gitlab', 'Not authenticated: not logged in to gitlab.com'],
			['azure-devops', 'Authenticated'],
		]);
	});

	test('a pending version check does not hold up another provider', async () => {
		const { calls, runner } = deferredRunner();
		let done = false;
		const pending = getSourceControlStatus({ runner }).then((rows) => {
			done = true;
			return rows;
		});
		for (const command of ['git', 'glab', 'az']) {
			(await started(calls, `${command} --version`)).resolve(ok(`${command} version 1.0`));
		}
		(await started(calls, 'glab auth status')).resolve(ok(''));
		(await started(calls, 'az account show --output none')).resolve(ok(''));
		await settle();
		expect(calls.some((call) => call.key === 'gh auth status')).toBe(false);
		expect(done).toBe(false);

		(await started(calls, 'gh --version')).resolve(ok('gh version 2.60.0'));
		(await started(calls, 'gh auth status')).resolve(ok('Logged in to github.com'));
		const rows = await pending;
		expect(rows.map((row) => row.authStatus)).toEqual([
			null,
			'Authenticated',
			'Authenticated',
			'Authenticated',
		]);
	});

	test('a failed, timed-out or missing provider never runs its sign-in check', async () => {
		const { calls, runner } = deferredRunner();
		const pending = getSourceControlStatus({ runner });
		(await started(calls, 'git --version')).resolve(ok('git version 2.47.0'));
		(await started(calls, 'gh --version')).resolve({
			exitCode: null,
			stderr: 'Timed out after 2500ms',
			stdout: '',
			timedOut: true,
		});
		(await started(calls, 'glab --version')).resolve({
			exitCode: 1,
			stderr: 'glab: unknown flag',
			stdout: '',
		});
		(await started(calls, 'az --version')).resolve({
			exitCode: null,
			stderr: 'spawn az ENOENT',
			stdout: '',
		});
		const rows = await pending;
		await settle();
		expect(calls.map((call) => call.key)).toEqual([
			'git --version',
			'gh --version',
			'glab --version',
			'az --version',
		]);
		expect(
			rows.slice(1).map((row) => [row.id, row.status, row.detail, row.authStatus]),
		).toEqual([
			['github', 'unavailable', 'Timed out after 2500ms', null],
			['gitlab', 'unavailable', 'glab: unknown flag', null],
			['azure-devops', 'missing', 'spawn az ENOENT', null],
		]);
		expect(rows.slice(1).every((row) => row.version === null)).toBe(true);
	});

	test('keeps the provider order and fields whichever check finishes first', async () => {
		const { calls, runner } = deferredRunner();
		const pending = getSourceControlStatus({ runner });
		(await started(calls, 'az --version')).resolve(ok('azure-cli 2.65.0\n\ncore 2.65.0'));
		(await started(calls, 'az account show --output none')).resolve(ok(''));
		(await started(calls, 'glab --version')).resolve(ok('glab 1.48.0 (2024-10-15)'));
		(await started(calls, 'glab auth status')).resolve({
			exitCode: 1,
			stderr: '',
			stdout: 'No token found',
		});
		(await started(calls, 'gh --version')).resolve(
			ok('gh version 2.60.0 (2024-10-01)\nhttps://github.com/cli/cli/releases/tag/v2.60.0'),
		);
		(await started(calls, 'gh auth status')).resolve(ok('Logged in to github.com'));
		(await started(calls, 'git --version')).resolve(ok('git version 2.47.0.windows.1'));
		expect(await pending).toEqual([
			{
				authStatus: null,
				command: 'git --version',
				detail: 'Available',
				id: 'git',
				label: 'Git',
				status: 'available',
				version: 'git version 2.47.0.windows.1',
			},
			{
				authStatus: 'Authenticated',
				command: 'gh --version',
				detail: 'Available',
				id: 'github',
				label: 'GitHub',
				status: 'available',
				version: 'gh version 2.60.0 (2024-10-01)',
			},
			{
				authStatus: 'Not authenticated: No token found',
				command: 'glab --version',
				detail: 'Available',
				id: 'gitlab',
				label: 'GitLab',
				status: 'available',
				version: 'glab 1.48.0 (2024-10-15)',
			},
			{
				authStatus: 'Authenticated',
				command: 'az --version',
				detail: 'Available',
				id: 'azure-devops',
				label: 'Azure DevOps',
				status: 'available',
				version: 'azure-cli 2.65.0',
			},
		]);
	});
});
