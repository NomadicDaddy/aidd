import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveLaunchCommands } from '../../backend/src/services/appLauncher/launchCommands.ts';
import { TargetAppLease } from '../../backend/src/services/appLauncher/targetAppLease.ts';
import { appDeclaration, declaredAppProject } from '../_helpers/declared-app.ts';

async function project(pkg: unknown, declaration: unknown = null): Promise<string> {
	const dir = await declaredAppProject(declaration);
	await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));
	return dir;
}

const frontendOnly = { scripts: { dev: 'bun run --cwd frontend dev' } };

describe('resolveLaunchCommands', () => {
	test('starts the declared command in place of the dev script', async () => {
		const commands = await resolveLaunchCommands(await project(frontendOnly, appDeclaration()));
		expect(commands).toMatchObject({
			kind: 'generic',
			start: ['bun', 'server.ts', '--port', '47000'],
			stop: null,
		});
	});

	test('never labels a declared command as a Spernakit start', async () => {
		const declaration = appDeclaration({ command: ['bun', 'run', 'start'] });
		const commands = await resolveLaunchCommands(await project({}, declaration));
		expect(commands.label).toBe('bun run start (declared)');
	});

	test('refuses a dev script that serves only the frontend of an app with a server', async () => {
		const dir = await project(frontendOnly);
		expect((await resolveLaunchCommands(dir)).start).toEqual(['bun', 'run', 'dev']);
		await mkdir(join(dir, 'backend'));
		await expect(resolveLaunchCommands(dir)).rejects.toThrow('starts only the frontend');
	});

	test('refuses an invalid declaration, naming the problem', async () => {
		const dir = await project({ scripts: { dev: 'vite' } }, { port: 1 });
		await expect(resolveLaunchCommands(dir)).rejects.toThrow('.aidd/app.json');
	});
});

test('a run leaves a declared app that is down to its agent', async () => {
	const lease = new TargetAppLease({
		isRunFinished: async () => true,
		launcher: {
			getStatus: () => Promise.reject(new Error('no record')),
			start: () => Promise.reject(new Error('started')),
			stop: () => Promise.reject(new Error('stopped')),
		},
		probe: async () => 'unreachable',
		rootDir: 'D:/applications/aidd',
	});
	const dir = await project({}, appDeclaration());
	expect(await lease.holdForRun(dir, 'http://127.0.0.1:47000', 'run-1')).toEqual({});
	const undeclared = await lease.holdForRun(await project({}), 'http://localhost:1', 'run-2');
	expect(undeclared.unavailableReason).toContain('started');
	lease.dispose();
});
