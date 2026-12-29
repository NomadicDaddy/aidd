import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AgentEvent } from 'aidd-shared/backends/types';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import { AppVerifier } from '../../cli/src/orchestrator/run/app-verification.ts';
import { EXT_APP_UNAVAILABLE_ENV, EXT_APP_URL_ENV } from '../../shared/src/metadata/active-runs.ts';
import { appDeclaration, declaredAppProject, freePort } from '../_helpers/declared-app.ts';

// The run that launched this suite may itself carry these.
const names = [EXT_APP_URL_ENV, EXT_APP_UNAVAILABLE_ENV];
const saved = names.map((name) => process.env[name]);
beforeEach(() => {
	for (const name of names) delete process.env[name];
});
const servers: { stop: () => Promise<unknown> }[] = [];
afterEach(async () => {
	for (const server of servers.splice(0)) await server.stop();
	for (const [index, name] of names.entries()) {
		if (saved[index] === undefined) delete process.env[name];
		else process.env[name] = saved[index];
	}
});

const verifier = (projectDir: string, mode: 'coding' | 'directive' = 'coding'): AppVerifier =>
	new AppVerifier({ mode, projectDir, repoDir: projectDir });

const ran = (command: string): AgentEvent =>
	({ args: { command }, id: '1', tool: 'Bash', type: 'tool_call' }) as unknown as AgentEvent;

/** Start the app as an agent would, from the offered command line. */
async function start(projectDir: string, commandLine: string, url: string) {
	const child = Bun.spawn(commandLine.split(' '), {
		cwd: projectDir,
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
	const server = {
		stop: async () => {
			child.kill();
			await child.exited;
		},
	};
	servers.push(server);
	for (let attempt = 0; attempt < 100; attempt++) {
		const text = await fetch(url).then(
			(response) => response.text(),
			() => null,
		);
		if (text !== null) return { ...server, text };
		await Bun.sleep(100);
	}
	throw new Error(`${url} never answered`);
}

async function offered() {
	const port = freePort();
	const projectDir = await declaredAppProject(appDeclaration({ port }));
	const app = verifier(projectDir);
	const context = await app.prepare();
	if (!context.appStart || !context.appUrl) throw new Error(JSON.stringify(context));
	return { app, appStart: context.appStart, appUrl: context.appUrl, port, projectDir };
}

describe('AppVerifier.prepare', () => {
	test('offers the declared command on a copy of the committed fixture', async () => {
		const { appStart, appUrl, port, projectDir } = await offered();
		expect(appUrl).toBe(`http://127.0.0.1:${port}`);
		expect(appStart.commandLine).toBe(
			`bun server.ts --port ${port} --library ${appStart.dataDir}`,
		);
		expect(appStart.dataDir).toContain('/.aidd/runtime/app-data/');
		// The untracked file beside the fixture may be real data.
		expect(await readdir(appStart.dataDir)).toEqual(['note.md']);
		const ignore = join(projectDir, '.aidd', 'runtime', 'app-data', '.gitignore');
		expect(await readFile(ignore, 'utf8')).toBe('*\n');
	});

	test('reuses a live app at the declared address', async () => {
		const { appStart, appUrl, projectDir } = await offered();
		await start(projectDir, appStart.commandLine, appUrl);
		expect(await verifier(projectDir).prepare()).toEqual({ appUrl, appUrlStatus: 'live' });
	});

	test('is blocked with no address and no declaration, only where a live check can be owed', async () => {
		const projectDir = await declaredAppProject(null);
		const { appBlockedReason, ...rest } = await verifier(projectDir).prepare();
		expect(appBlockedReason).toContain('does not declare how to start it');
		expect(rest).toEqual({});
		expect(await verifier(projectDir, 'directive').prepare()).toEqual({});
	});

	test('is blocked, naming why, when the fixture is missing or not committed', async () => {
		const missing = await declaredAppProject(
			appDeclaration({ fixture: 'gone', port: freePort() }),
		);
		expect((await verifier(missing).prepare()).appBlockedReason).toContain(
			'its fixture folder `gone` is missing',
		);
		const untracked = await declaredAppProject(
			appDeclaration({ fixture: 'data', port: freePort() }),
		);
		await mkdir(join(untracked, 'data'));
		expect((await verifier(untracked).prepare()).appBlockedReason).toContain(
			'`data` is not committed',
		);
	});

	test('is blocked when the declaration is invalid', async () => {
		const projectDir = await declaredAppProject({ port: 1 });
		expect((await verifier(projectDir).prepare()).appBlockedReason).toContain('is not valid');
	});

	test('keeps the park for an address the panel handed over that does not answer', async () => {
		const projectDir = await declaredAppProject(null);
		const appUrl = `http://127.0.0.1:${freePort()}`;
		process.env[EXT_APP_URL_ENV] = appUrl;
		process.env[EXT_APP_UNAVAILABLE_ENV] = 'it crashed';
		expect(await verifier(projectDir).prepare()).toEqual({
			appUnavailableReason: 'it crashed',
			appUrl,
			appUrlStatus: 'unreachable',
		});
	});

	test('sweeps a copy an earlier run could not remove', async () => {
		const { app, appStart } = await offered();
		const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
		await utimes(appStart.dataDir, old, old);
		await app.prepare();
		expect(existsSync(appStart.dataDir)).toBe(false);
	});
});

describe('AppVerifier.settle', () => {
	test('names a server the agent started and stopped, and removes the copy', async () => {
		const { app, appStart, appUrl, port, projectDir } = await offered();
		const server = await start(projectDir, appStart.commandLine, appUrl);
		expect(server.text).toBe('synthetic note');
		await server.stop();
		await app.beforeReap();
		const command = `${appStart.commandLine} &`;
		expect(await app.settle([ran('ls'), ran(command)])).toContain('stopped by the agent');
		expect(app.server).toEqual({
			address: appUrl,
			command,
			dataDir: appStart.dataDir,
			port,
			stopResult: 'stopped by the agent',
		});
		expect(existsSync(appStart.dataDir)).toBe(false);
	});

	test('says when aidd had to stop it', async () => {
		const { app, appStart, appUrl, projectDir } = await offered();
		const server = await start(projectDir, appStart.commandLine, appUrl);
		await app.beforeReap();
		await server.stop();
		await app.settle([]);
		expect(app.server).toMatchObject({ command: null, stopResult: 'stopped by aidd' });
	});

	test('says when it still runs, and the next iteration does not take it for the app', async () => {
		const { app, appStart, appUrl, projectDir } = await offered();
		const server = await start(projectDir, appStart.commandLine, appUrl);
		await app.beforeReap();
		await app.settle([ran(appStart.commandLine)]);
		expect(app.server?.stopResult).toBe('still running');
		expect((await app.prepare()).appBlockedReason).toContain('an earlier iteration');
		expect(app.server).toBeUndefined();
		await server.stop();
		expect((await app.prepare()).appStart).toBeDefined();
	});

	test('names no server when the agent started none', async () => {
		const { app } = await offered();
		await app.beforeReap();
		expect(await app.settle([ran('bun test')])).toBeUndefined();
		expect(app.server).toBeUndefined();
	});
});
