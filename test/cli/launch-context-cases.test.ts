import { describe, expect, test } from 'bun:test';
import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AppLaunchContext } from '../../cli/src/prompts/compile/launch-context.ts';

import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { compilePrompt } from '../../cli/src/prompts/compile.ts';

const rootDir = join(import.meta.dir, '..', '..');
const appUrl = 'http://127.0.0.1:47000';
const config = {
	cli: 'native',
	maxIterations: 1,
	reasoningEffort: 'low',
	web: defaultWebConfig,
} as unknown as ResolvedConfig;

/** The launch context of a coding prompt compiled for one case, and the whole prompt. */
async function compiled(app: AppLaunchContext): Promise<{ context: string; text: string }> {
	const plan = resolveRunPlan(parseArgs(['--project-dir', '.', '--cli', 'native']), config);
	const { text } = await compilePrompt(plan.prompt, { rootDir, ...app });
	const [context = ''] = text.slice(text.lastIndexOf('## Run launch context')).split('\n---\n');
	return { context, text };
}

const start = {
	commandLine: 'bun server.ts --library D:/p/.aidd/runtime/app-data/c1',
	dataDir: 'D:/p/.aidd/runtime/app-data/c1',
	port: 47_000,
};

describe('how the run launch context says the app may be reached', () => {
	test('a live app is reused and none is started', async () => {
		const { context } = await compiled({ appUrl, appUrlStatus: 'live' });
		expect(context).toContain('launch your own instance');
		expect(context).not.toContain('you may start');
	});

	test('an unreachable app parks', async () => {
		const { context } = await compiled({ appUrl, appUrlStatus: 'unreachable' });
		expect(context).toContain('Do **not** start, restart, or rebuild a server');
		expect(context).toContain('`blocked` (`passes: false`)');
		expect(context).not.toContain('you may start');
	});

	test('an unreachable app says who starts it: the panel, or the person at the terminal', async () => {
		const down = { appUrl, appUrlStatus: 'unreachable' } as const;
		const panel = await compiled(down);
		expect(panel.context).toContain("Starting the app is aidd's job");
		const terminal = await compiled({ ...down, personStartsApp: true });
		expect(terminal.context).toContain('has to start the app first');
		expect(terminal.context).toContain('Do **not** start, restart, or rebuild a server');
		expect(terminal.context).not.toContain("aidd's job");
	});

	test('a declared app may be started, by that command on that copy only', async () => {
		const { context, text } = await compiled({ appStart: start, appUrl });
		expect(context).toContain('No application is running for this run');
		expect(context).toContain(`\`\`\`sh\n${start.commandLine}\n\`\`\``);
		expect(context).toContain('port 47000');
		expect(context).toContain(`\`${start.dataDir}\`, a disposable copy`);
		expect(context).toContain('default data folder');
		expect(context).toContain('A command from a README');
		expect(context).toContain('loopback only');
		expect(context).toContain('stop that server and every process it started');
		expect(text).toContain(`agent-browser open ${appUrl}`);
	});

	test('no declaration, or a missing fixture, parks with the reason and permits no start', async () => {
		const { context } = await compiled({ appBlockedReason: 'its fixture folder is missing' });
		expect(context).toContain(
			'Live verification is **blocked** for this iteration: its fixture',
		);
		expect(context).toContain("don't mention live verification in your final response");
		expect(context).toContain('Do **not** start any server');
		expect(context).toContain('`blocked` (`passes: false`)');
		expect(context).toContain('emit no `AIDD_RESULT`');
		expect(context).not.toContain('you may start');
		expect(context).not.toContain('waiting_approval');
	});
});

test('testing-requirements.md limits the reuse-only rule to a launch context that names a live app', async () => {
	const path = join(rootDir, 'prompts', '_common', 'testing-requirements.md');
	const text = (await readFile(path, 'utf8')).replace(/\s+/gu, ' ');
	expect(text).toContain(
		'When it names a live app, reuse that instance and never start your own server to test against. This reuse-only rule applies only then.',
	);
	expect(text).toContain('When it permits a start, run only the exact command it gives');
	expect(text).toContain('When it says live verification is blocked, start no server');
});

test.each(['coding.md', 'in-progress.md'])('%s follows the three cases', async (name) => {
	const text = await readFile(join(rootDir, 'prompts', name), 'utf8');
	for (const words of ['names a live app', 'permits a start', 'verification is blocked'])
		expect(text).toContain(words);
	expect(text).toContain('never permission to start a server');
});
