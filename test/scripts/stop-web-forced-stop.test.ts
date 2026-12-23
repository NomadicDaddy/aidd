import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { stopPidFileProcess } from '../../scripts/lib/stop-web/process-control.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { FakeMachine } from '../_helpers/fake-machine.ts';
import { testTempDir } from '../_helpers/temp.ts';

// stop:web --force on a fake machine. The recorded number is a live one, this test's parent, so
// the liveness check passes; every stop goes to the fake, and the preload refuses real ones.
const PID = process.ppid;
const temps: string[] = [];
const log = spyOn(console, 'log').mockImplementation(() => undefined);

afterEach(async () => {
	log.mockClear();
	for (const dir of temps.splice(0)) await removeTempTree(dir);
});

async function forcedStop(machine: FakeMachine) {
	const logs = await testTempDir('aidd-stop-web-forced-');
	temps.push(logs);
	const { pid, startId } = machine.identity('backend');
	await writeFile(join(logs, 'backend.pid'), JSON.stringify({ pid, startId }), 'utf8');
	const result = await stopPidFileProcess(logs, 3210, machine.deps);
	return { fileKept: existsSync(join(logs, 'backend.pid')), result };
}

test.each(['linux', 'win32'] as const)('on %s, stops the backend and its server', async (on) => {
	const machine = new FakeMachine(on);
	machine.start('backend', PID, 1, 10);
	machine.start('server', 200, PID, 11);
	expect(await forcedStop(machine)).toEqual({ fileKept: false, result: 'stopped' });
	expect([...machine.stopped].sort()).toEqual(['backend', 'server']);
});

test('an ended backend whose server will not stop is unconfirmed, and keeps its file', async () => {
	const machine = new FakeMachine('linux');
	machine.start('backend', PID, 1, 10);
	machine.start('server', 200, PID, 11, { stoppable: false });
	expect(await forcedStop(machine)).toEqual({ fileKept: true, result: 'unconfirmed' });
	expect(machine.isRunning('server')).toBe(true);
});

test('an unread process list is unconfirmed, and keeps its file', async () => {
	const machine = new FakeMachine('linux');
	machine.start('backend', PID, 1, 10);
	machine.listFails = true;
	expect(await forcedStop(machine)).toEqual({ fileKept: true, result: 'unconfirmed' });
});
