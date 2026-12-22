import { describe, expect, test } from 'bun:test';

import { parseStartWebArgs, resolveReleasePort } from '../../scripts/lib/start-web/args.ts';
import {
	createBackendForegroundSpawnOptions,
	createBackendSpawnOptions,
} from '../../scripts/start-web.ts';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('start-web restart supervisor args', () => {
	test('defaults release wait to the target configured port', () => {
		const options = parseStartWebArgs(['--wait-for-release']);

		expect(options).toEqual({
			foreground: false,
			restartFrom: null,
			waitForRelease: true,
			waitForReleasePort: null,
		});
		expect(resolveReleasePort(options, 4555)).toBe(4555);
	});

	test('can wait for the active listener port during a port-changing restart', () => {
		const options = parseStartWebArgs([
			'--wait-for-release',
			'--wait-for-release-port',
			'3210',
		]);

		expect(options).toEqual({
			foreground: false,
			restartFrom: null,
			waitForRelease: true,
			waitForReleasePort: 3210,
		});
		expect(resolveReleasePort(options, 4555)).toBe(3210);
	});

	test('can run the web backend in the foreground', () => {
		const options = parseStartWebArgs(['--foreground']);

		expect(options).toEqual({
			foreground: true,
			restartFrom: null,
			waitForRelease: false,
			waitForReleasePort: null,
		});
	});

	test('the panel restart names the backend that asked for it', () => {
		const options = parseStartWebArgs([
			'--restart-handoff',
			ID,
			'--restart-from-pid',
			'4321',
			'--restart-from-start-id',
			'start-1',
		]);

		expect(options).toEqual({
			foreground: false,
			restartFrom: { id: ID, pid: 4321, startId: 'start-1' },
			waitForRelease: false,
			waitForReleasePort: null,
		});
	});

	test('a requester with no start id is named by its pid alone', () => {
		const options = parseStartWebArgs(['--restart-handoff', ID, '--restart-from-pid', '4321']);
		expect(options.restartFrom).toEqual({ id: ID, pid: 4321, startId: null });
	});

	test('rejects a handoff without its id or its requester', () => {
		expect(() => parseStartWebArgs(['--restart-handoff', ID])).toThrow(/restart-from-pid/);
		expect(() =>
			parseStartWebArgs(['--restart-handoff', '', '--restart-from-pid', '1']),
		).toThrow(/restart-handoff/);
		expect(() => parseStartWebArgs(['--restart-from-pid', '4321'])).toThrow(/restart-handoff/);
		expect(() =>
			parseStartWebArgs(['--restart-handoff', ID, '--restart-from-pid', 'x']),
		).toThrow(/process id/);
	});

	test('rejects a handoff id that is not a UUID, since it becomes a file name', () => {
		for (const id of ['../../outside', 'id-1', `${ID}/x`]) {
			expect(() =>
				parseStartWebArgs(['--restart-handoff', id, '--restart-from-pid', '1']),
			).toThrow(/must be a UUID/);
		}
	});

	test('rejects invalid release ports', () => {
		expect(() =>
			parseStartWebArgs(['--wait-for-release', '--wait-for-release-port', '70000']),
		).toThrow(/wait-for-release-port/);
	});

	test('spawns the web backend with explicit detached Windows-safe options', () => {
		const options = createBackendSpawnOptions(1, 2);

		expect(options).toMatchObject({
			detached: true,
			stderr: 2,
			stdin: 'ignore',
			stdout: 1,
			windowsHide: true,
		});
		expect(options.cwd.replace(/\\/g, '/')).toEndWith('/backend');
	});

	test('spawns the foreground web backend with inherited stdio', () => {
		const options = createBackendForegroundSpawnOptions();

		expect(options).toMatchObject({
			stderr: 'inherit',
			stdin: 'inherit',
			stdout: 'inherit',
			windowsHide: true,
		});
		expect('detached' in options).toBe(false);
		expect(options.cwd.replace(/\\/g, '/')).toEndWith('/backend');
	});
});
