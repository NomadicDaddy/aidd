import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { AgentEvent, CLIBackend, PromptInput } from 'aidd-shared/backends/types';
import { EXT_APP_UNAVAILABLE_ENV, EXT_APP_URL_ENV } from 'aidd-shared/metadata/active-runs';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { VerificationServer } from '../../cli/src/orchestrator/run/app-verification.ts';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	appDeclaration,
	declaredAppProject,
	freePort,
	ownRequest,
	probedByAidd,
} from '../_helpers/declared-app.ts';
import { plan, rootDir } from './_helpers/orchestrator-fixture.ts';

const names = [EXT_APP_URL_ENV, EXT_APP_UNAVAILABLE_ENV];
const saved = names.map((name) => process.env[name]);
beforeEach(() => {
	for (const name of names) delete process.env[name];
});
afterEach(() => {
	for (const [index, name] of names.entries()) {
		if (saved[index] === undefined) delete process.env[name];
		else process.env[name] = saved[index];
	}
});

/** An agent that runs the start its prompt permits, reads the app, and stops it. */
class VerifyingAgent implements CLIBackend {
	readonly idleDefaults = { killMs: 30_000, nudgeMs: 20_000 };
	readonly name = 'native' as const;
	command = '';
	seen = '';
	private readonly url: string;

	constructor(url: string) {
		this.url = url;
	}

	async *runPrompt(input: PromptInput): AsyncIterable<AgentEvent> {
		const context = JSON.stringify(input).split('No application is running for this run')[1];
		this.command = /```sh\\n(.+?)\\n```/u.exec(context ?? '')?.[1] ?? '';
		yield { args: { command: this.command }, tool: 'bash', type: 'tool_call' };
		const child = Bun.spawn(this.command.split(' '), {
			cwd: input.cwd,
			stderr: 'ignore',
			stdout: 'ignore',
			windowsHide: true,
		});
		for (let attempt = 0; attempt < 100 && this.seen === ''; attempt++) {
			this.seen = await fetch(this.url, ownRequest).then(
				(response) => response.text(),
				() => '',
			);
			if (this.seen === '') await Bun.sleep(100);
		}
		await probedByAidd(this.url);
		child.kill();
		await child.exited;
		yield { chunk: 'Checked the note in the running app.\n', type: 'assistant_text' };
		yield { exitCode: 0, filesModified: [], type: 'done' };
	}
}

test('a run starts the declared app on a fixture copy, and its iteration record names the server', async () => {
	const port = freePort();
	const projectDir = await declaredAppProject(appDeclaration({ port }));
	const feature = join(projectDir, '.aidd', 'features', 'feature-core');
	await mkdir(feature, { recursive: true });
	const record = {
		id: 'feature-core',
		passes: false,
		priority: 1,
		status: 'backlog',
		title: 'C',
	};
	await writeFile(join(feature, 'feature.json'), JSON.stringify(record));
	const address = `http://127.0.0.1:${port}`;
	const backend = new VerifyingAgent(address);

	await runOrchestrator(plan(projectDir, ['--max-iterations', '1']), {
		backend,
		rootDir,
		store: new FileAiddStore(projectDir),
	});

	expect(backend.seen).toBe('synthetic note');
	const iteration = JSON.parse(
		await readFile(join(projectDir, '.aidd', 'iterations', '001.json'), 'utf8'),
	) as { verificationServer?: VerificationServer };
	expect(iteration.verificationServer).toEqual({
		address,
		command: backend.command,
		dataDir: backend.command.split(' ').at(-1) ?? '',
		port,
		stopResult: 'stopped by the agent',
	});
	expect(iteration.verificationServer?.dataDir).toContain('/.aidd/runtime/app-data/');
}, 60_000);
