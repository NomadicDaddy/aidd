import { parseArgs } from 'aidd-shared/args/index';
import { type BackendName, backendNames } from 'aidd-shared/plan/types';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { describe, expect, test } from 'bun:test';

import { windDownNote } from '../../cli/src/orchestrator/run/carryover-notes.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { compilePrompt } from '../../cli/src/prompts/compile.ts';
import { rootDir } from './_helpers/orchestrator-fixture.ts';

// refresh-project-artifacts leaves its edits for the project's lead. aidd's own prompt used to order
// the commit the skill rules out, so every sentence of the prompt is checked, for every backend.

const config: ResolvedConfig = {
	cli: 'native',
	reasoningEffort: 'low',
	maxConsecutiveTimeoutRetries: 2,
	maxIterations: 10,
	timeoutSeconds: 3600,
	preflightDoctor: false,
	idleTimeoutSeconds: 900,
	idleNudgeTimeoutSeconds: 600,
	dirtyTreeThreshold: 50,
	noWorkBackoffMs: 30_000,
	noClean: false,
	quitOnAbort: 0,
	rateLimitBufferSeconds: 60,
	rateLimitBackoffSeconds: 300,
	web: defaultWebConfig,
};

/** Every way the prompt orders a commit; prose that only mentions commits doesn't match. */
const commitOrders =
	/^\W*(?:\d+\.\s+)?commit (?:all|every|non-ignored|tracked)|commit every non-ignored|\bcommit only\b|git commit -m|`git commit` completed/gim;

async function compiled(cli: BackendName, skillId: string): Promise<string> {
	const argv = ['--project-dir', '.', '--cli', cli, '--prompt', 'Refresh the artifacts.'];
	const { prompt } = resolveRunPlan(parseArgs(argv), config);
	prompt.skillId = skillId;
	return (
		await compilePrompt(prompt, {
			aiddMetadataUntracked: true,
			includeProjectContext: false,
			rootDir,
		})
	).text;
}

describe('the prompt of a refresh-project-artifacts run', () => {
	test.each([...backendNames])('orders no commit on %s', async (cli) => {
		const text = await compiled(cli, 'refresh-project-artifacts');
		expect(text.match(commitOrders)).toBeNull();
		expect(text).toContain('metadata is **not tracked by git** here');
		expect(text).toContain('GIT POLICY: THIS RUN COMMITS NOTHING');
		expect(text).toContain('leave your edits uncommitted in the working tree');
		expect(text).toContain('AIDD_RESULT: {"directiveCompleted":true}');
	});

	test.each([...backendNames])(
		'is the only one changed: others still commit on %s',
		async (cli) => {
			const orders = (await compiled(cli, 'document-changes')).match(commitOrders) ?? [];
			expect(orders.length).toBeGreaterThanOrEqual(6);
		},
	);

	test('gets a time warning that orders no commit either', () => {
		const note = windDownNote(60_000, true);
		expect(note).not.toContain('git commit');
		expect(note).not.toContain('uncommitted changes behind');
		expect(note).toContain('leave it uncommitted in the working tree');
		expect(windDownNote(60_000).match(commitOrders)).not.toBeNull();
	});
});
