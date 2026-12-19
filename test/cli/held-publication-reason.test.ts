// A first step whose publication stops partway is withheld, and its reason says how to finish it. A
// session's later steps may still add to the hold, so inside one the reason waits for the session
// and names no land command (remediation-20261218-held-session-never-passes-its-held-step,
// criterion 4; Roger #106001).

import { describe, expect, test } from 'bun:test';

import { commitFile } from './_helpers/held-run-fixture.ts';
import {
	HOLD,
	record,
	recordPath,
	SESSION,
	sessionProject,
	startStep,
} from './_helpers/held-session-fixture.ts';
import { dieAt, put } from './_helpers/publishing-fixture.ts';

async function cutShort(holdSession: null | string): Promise<string | undefined> {
	const projectDir = await sessionProject();
	const step = await startStep(projectDir, HOLD, { holdSession });
	await commitFile(step.worktree.dir, 'first.txt', 'first\n');
	await put(step.worktree.dir, recordPath('one'), record('one', 'completed'));
	const result = await step.finish(0, { seam: dieAt('journal') });
	expect(result.mergeStatus).toBe('withheld');
	return result.withheldReason;
}

describe('a first step whose publication was cut short', () => {
	test('in a session, waits for the session and names no land command', async () => {
		const reason = await cutShort(SESSION);
		expect(reason).toContain('publishing the hold stopped (died at journal 1)');
		expect(reason).toContain(`once pipeline session ${SESSION} has ended, land run ${HOLD}`);
		expect(reason).not.toContain('aidd land');
	}, 30_000);

	test('on its own, names the land command that finishes it', async () => {
		const reason = await cutShort(null);
		expect(reason).toContain('publishing the hold stopped (died at journal 1)');
		expect(reason).toContain(`finish it with aidd land --project-dir`);
		expect(reason).toContain(`--run ${HOLD}`);
	}, 30_000);
});
