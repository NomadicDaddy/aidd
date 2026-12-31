// Every call that offers an `aidd land` command, each checked for a session that still has steps to
// run (worktree-hold-launch-and-recipe-steps, clause 10; Morticia #105981,
// #106012). A new call, in a new file or one already listed, fails here until someone checks it the
// same way and adds it below. The behaviour tests are the proof; this only flags calls to review.

import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';

const ROOTS = ['backend/src', 'cli/src', 'shared/src'];
const CALL = /\blandCommand\(/gu;

// Each file's calls, with why each may name the command while a session can still be running.
const CHECKED: Record<string, string[]> = {
	'backend/src/services/pipeline/heldWork.ts': ['only once the session is no longer active'],
	'backend/src/services/pipeline/sessionLook.ts': ['only once the session is no longer active'],
	'backend/src/services/run/runHeld.ts': ['only for a run outside a session'],
	'cli/src/orchestrator/run/finalization-outcome.ts': ['only for a run outside a session'],
	'cli/src/orchestrator/run/hold-finalize.ts': [
		'recovery of a stopped publication, and only for a run outside a session',
	],
	'shared/src/runs/held-branch.ts': [
		'a failed step that closed the session (SessionHolds.settle)',
	],
};

async function calls(): Promise<Record<string, number>> {
	const found: Record<string, number> = {};
	for (const root of ROOTS) {
		for await (const path of new Glob('**/*.ts').scan({ cwd: root })) {
			const file = `${root}/${path.replaceAll('\\', '/')}`;
			if (file === 'shared/src/runs/land-command.ts') continue;
			const count = (await Bun.file(file).text()).match(CALL)?.length ?? 0;
			if (count > 0) found[file] = count;
		}
	}
	return found;
}

describe('calls that offer an aidd land command', () => {
	test('are exactly the ones checked for a session with steps left, file by file', async () => {
		const checked = Object.fromEntries(
			Object.entries(CHECKED).map(([file, reasons]) => [file, reasons.length]),
		);
		expect(await calls()).toEqual(checked);
	});
});
