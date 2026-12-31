import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AgentEvent } from 'aidd-shared/backends/types';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AppVerifier } from '../../cli/src/orchestrator/run/app-verification.ts';
import { EXT_APP_UNAVAILABLE_ENV, EXT_APP_URL_ENV } from '../../shared/src/metadata/active-runs.ts';
import {
	appDeclaration,
	declaredAppProject,
	freePort,
	ownRequest,
	probedByAidd,
} from '../_helpers/declared-app.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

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

const verifier = (
	projectDir: string,
	mode: 'coding' | 'directive' = 'coding',
	runId = 'run-1',
): AppVerifier => new AppVerifier({ mode, projectDir, repoDir: projectDir, runId });

const ran = (command: string, tool = 'Bash'): AgentEvent =>
	({ args: { command }, id: '1', tool, type: 'tool_call' }) as unknown as AgentEvent;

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
		const text = await fetch(url, ownRequest).then(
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
		const port = freePort();
		const projectDir = await declaredAppProject(appDeclaration({ port }));
		const appUrl = `http://127.0.0.1:${port}`;
		const command = `bun server.ts --port ${port} --library fixtures/library`;
		await start(projectDir, command, appUrl);
		expect(await verifier(projectDir).prepare()).toMatchObject({
			appUrl,
			appUrlStatus: 'live',
		});
	});

	test("never takes another run's server for the project's app, even once that run ended", async () => {
		const { app, appStart, appUrl, projectDir } = await offered();
		const other = verifier(projectDir, 'coding', 'run-2');
		const server = await start(projectDir, appStart.commandLine, appUrl);
		expect((await other.prepare()).appBlockedReason).toContain('another run, run-1,');
		await app.beforeReap();
		await app.settle([ran(appStart.commandLine)]);
		expect((await other.prepare()).appBlockedReason).toContain('another run, run-1,');
		await server.stop();
	});

	test('one run at a time may start the app on its port', async () => {
		const { app, projectDir } = await offered();
		const other = verifier(projectDir, 'coding', 'run-2');
		expect((await other.prepare()).appBlockedReason).toContain(
			'another run, run-1, may start it',
		);
		await app.settle([]);
		expect((await other.prepare()).appStart).toBeDefined();
	});

	test('drops the claim of a run that is gone once the port is quiet', async () => {
		const { app, port, projectDir } = await offered();
		await app.settle([]);
		const claims = join(projectDir, '.aidd', 'runtime', 'app-data', 'ports', String(port));
		const gone = Bun.spawn(['bun', '--version'], { stdout: 'ignore', windowsHide: true });
		await gone.exited;
		await writeFile(
			join(claims, 'gone.json'),
			JSON.stringify({ pid: gone.pid, runId: 'run-0', startId: 'none' }),
		);
		expect((await app.prepare()).appStart).toBeDefined();
		expect(existsSync(join(claims, 'gone.json'))).toBe(false);
	});

	test('a failed fixture copy gives the port back', async () => {
		const projectDir = await declaredAppProject(
			appDeclaration({ fixture: 'gone', port: freePort() }),
		);
		for (const runId of ['run-1', 'run-2']) {
			const context = await verifier(projectDir, 'coding', runId).prepare();
			expect(context.appBlockedReason).toContain('`gone` is missing');
		}
	});

	test("finds aidd's own panel for a run no panel launched, and says a person starts it", async () => {
		const projectDir = await declaredAppProject(null);
		const panelUrl = `http://127.0.0.1:${freePort()}`;
		const app = new AppVerifier({
			mode: 'coding',
			panelUrl,
			projectDir,
			repoDir: projectDir,
			runId: 'run-1',
		});
		expect(await app.prepare()).toEqual({
			appUrl: panelUrl,
			appUrlStatus: 'unreachable',
			personStartsApp: true,
		});
	});

	test('is blocked with no address and no declaration, only where a live check can be owed', async () => {
		const projectDir = await declaredAppProject(null);
		const { appBlockedReason, ...rest } = await verifier(projectDir).prepare();
		expect(appBlockedReason).toContain('does not declare how to start it');
		expect(rest).toEqual({});
		expect(await verifier(projectDir, 'directive').prepare()).toEqual({});
	});

	test('is neither offered to a run that owes no live check, nor its port taken by one', async () => {
		const projectDir = await declaredAppProject(appDeclaration({ port: freePort() }));
		expect(await verifier(projectDir, 'directive', 'run-2').prepare()).toEqual({});
		expect((await verifier(projectDir).prepare()).appStart).toBeDefined();
		expect(await verifier(projectDir, 'directive', 'run-2').prepare()).toEqual({});
	});

	test('is blocked when a folder of the fixture leads out of it', async () => {
		const projectDir = await declaredAppProject(appDeclaration({ port: freePort() }));
		const library = join(projectDir, 'fixtures', 'library');
		await mkdir(join(library, 'sub'));
		await writeFile(join(library, 'sub', 'a.md'), 'synthetic');
		Bun.spawnSync(['git', '-C', projectDir, 'add', 'fixtures/library/sub'], {
			windowsHide: true,
		});
		await removeTempTree(join(library, 'sub'));
		await mkdir(join(projectDir, 'real'));
		await writeFile(join(projectDir, 'real', 'a.md'), 'real');
		await symlink(join(projectDir, 'real'), join(library, 'sub'), 'junction');
		expect((await verifier(projectDir).prepare()).appBlockedReason).toContain(
			'`fixtures/library/sub/a.md` is not inside the fixture folder',
		);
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
		await probedByAidd(appUrl);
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

	test('does not claim a server that never came up', async () => {
		const { app, appStart } = await offered();
		await app.beforeReap();
		const command = `echo "${appStart.commandLine}" > plan.txt`;
		expect(await app.settle([ran(command)])).toContain('never seen answering');
		expect(app.server).toMatchObject({ command, stopResult: 'never seen answering' });
	});

	test.each(['PowerShell', 'run_terminal_command'])('sees a start through %s', async (tool) => {
		const { app, appStart } = await offered();
		await app.settle([ran(appStart.commandLine, tool)]);
		expect(app.server?.command).toBe(appStart.commandLine);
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
