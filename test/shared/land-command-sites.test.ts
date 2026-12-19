// Every place that offers an `aidd land` command, each checked for a session that still has steps
// to run (remediation-20261218-held-session-never-passes-its-held-step, criterion 4; Morticia
// #105981). A new call fails here until someone checks it the same way and adds it below.

import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';

const ROOTS = ['backend/src', 'cli/src', 'shared/src'];

// Why each one may name the command while a session can still be running.
const CHECKED: Record<string, string> = {
	'backend/src/services/pipeline/heldWork.ts': 'only once the session is no longer active',
	'backend/src/services/run/runHeld.ts': 'only for a run outside a session',
	'cli/src/orchestrator/run/finalization-outcome.ts': 'only for a run outside a session',
	'cli/src/orchestrator/run/hold-finalize.ts':
		'recovery: a publication that stopped partway, which only aidd land finishes',
	'cli/src/orchestrator/run/join-hold.ts':
		'recovery: a hold whose publication was cut short, which only aidd land settles',
	'shared/src/runs/held-branch.ts': 'a failed step, which ends the session (SessionHolds.settle)',
};

async function callers(): Promise<string[]> {
	const found: string[] = [];
	for (const root of ROOTS) {
		for await (const path of new Glob('**/*.ts').scan({ cwd: root })) {
			const file = `${root}/${path.replaceAll('\\', '/')}`;
			if (file === 'shared/src/runs/land-command.ts') continue;
			if ((await Bun.file(file).text()).includes('landCommand(')) found.push(file);
		}
	}
	return found.sort();
}

describe('places that offer an aidd land command', () => {
	test('are exactly the ones checked for a session with steps left', async () => {
		expect(await callers()).toEqual(Object.keys(CHECKED).sort());
	});
});
