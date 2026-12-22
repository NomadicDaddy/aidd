import { describe, expect, test } from 'bun:test';

import { parseStartWebArgs } from '../../scripts/lib/start-web/args.ts';
import { stopOldBackend, type StopOldDeps } from '../../scripts/lib/start-web/restart-handoff.ts';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

/** Stop deps that record which way the old backend was stopped. */
function recordingDeps(calls: string[]): StopOldDeps {
	return {
		handOver: async (from) => {
			calls.push(`handOver ${from.id} ${from.pid}`);
			return null;
		},
		runStopWeb: () => {
			calls.push('stop:web');
			return true;
		},
		waitReleased: async (port) => {
			calls.push(`wait ${port}`);
			return true;
		},
	};
}

describe('stopOldBackend', () => {
	test('--wait-for-release only waits for the port, stopping nothing', async () => {
		const calls: string[] = [];
		const options = parseStartWebArgs([
			'--wait-for-release',
			'--wait-for-release-port',
			'3210',
		]);
		expect(await stopOldBackend(options, 4555, recordingDeps(calls))).toBe(true);
		expect(calls).toEqual(['wait 3210']);
	});

	test('the panel restart signals the backend that asked for it', async () => {
		const calls: string[] = [];
		const options = parseStartWebArgs(['--restart-handoff', ID, '--restart-from-pid', '4321']);
		expect(await stopOldBackend(options, 4555, recordingDeps(calls))).toBe(true);
		expect(calls).toEqual([`handOver ${ID} 4321`]);
	});

	test('a failed hand-over refuses the start', async () => {
		const options = parseStartWebArgs(['--restart-handoff', ID, '--restart-from-pid', '4321']);
		const deps = { ...recordingDeps([]), handOver: async () => 'did not stop' };
		expect(await stopOldBackend(options, 4555, deps)).toBe(false);
	});

	test('a plain start runs stop:web', async () => {
		const calls: string[] = [];
		expect(await stopOldBackend(parseStartWebArgs([]), 4555, recordingDeps(calls))).toBe(true);
		expect(calls).toEqual(['stop:web']);
	});
});
