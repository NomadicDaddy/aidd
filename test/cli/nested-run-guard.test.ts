import type { ResolvedConfig } from 'aidd-shared/config';

import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { refuseNestedAgentRun } from '../../cli/src/nested-run.ts';
import { prepareSkillRun } from '../../cli/src/skill-run.ts';
import { parseArgs } from '../../shared/src/args/index.ts';
import { AGENT_MARKER_ENV, withoutAgentMarker } from '../../shared/src/subprocess-env.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The execute-audit skill, launched from the panel as a skill run, started a second aidd run from
// inside the first: the outer one polled for two hours while the inner one audited, outside the
// panel's queue and linked to nothing (remediation-20261113-skill-run-nests-a-second-aidd-run).

const ROOT = resolve(import.meta.dir, '../..');

async function skillArgs(skill: string, skillArgsText: string) {
	const projectDir = await testTempDir('aidd-nested-skill-');
	const args = parseArgs([
		'--project-dir',
		projectDir,
		'--skill',
		skill,
		'--skill-args',
		skillArgsText,
	]);
	const config = {
		applicationsRoot: undefined,
		projectDir,
		web: { dataDir: join(projectDir, 'data') },
	} as unknown as ResolvedConfig;
	const prepared = await prepareSkillRun(args, config, ROOT);
	return { args, prepared };
}

describe('a skill that drives aidd becomes the run it would have started', () => {
	test('execute-audit with --audit-all is one audit run, still credited to the skill', async () => {
		const { args, prepared } = await skillArgs('execute-audit', 'htmx-debugger --audit-all');
		expect(args.auditMode).toBe(true);
		expect(args.auditAll).toBe(true);
		expect(args.skillId).toBeUndefined();
		expect(args.customPrompt).toBeUndefined();
		expect(args.directiveReadonly).toBe(false);
		expect(prepared?.driver).toMatchObject({ driverId: 'execute-audit', driverKind: 'skill' });
	});

	test('execute-audit with named audits keeps their order; the app word is not an audit', async () => {
		const { args } = await skillArgs('execute-audit', 'D:/apps/htmx-debugger SECURITY,LOGIC');
		expect(args.auditAll).toBe(false);
		expect(args.auditNames).toEqual(['SECURITY', 'LOGIC']);
	});

	test('a single-audit skill supplies its own audit', async () => {
		expect((await skillArgs('hygiene', 'htmx-debugger')).args.auditNames).toEqual(['HYGIENE']);
		expect((await skillArgs('watermark-audit', 'beazley.org')).args.auditNames).toEqual([
			'WATERMARK',
		]);
	});

	test('execute-audit with nothing to run is refused', async () => {
		await expect(skillArgs('execute-audit', 'htmx-debugger')).rejects.toThrow(
			'needs audit names or --audit-all',
		);
	});
});

describe('an agent run is not started from inside an aidd agent session', () => {
	test('the marker refuses every agent mode, and nothing without it', () => {
		const nested = { [AGENT_MARKER_ENV]: '1' };
		for (const mode of [
			'audit',
			'coding',
			'directive',
			'director',
			'interview',
			'todo',
		] as const) {
			expect(() => refuseNestedAgentRun(mode, nested)).toThrow(
				'inside an aidd agent session',
			);
			expect(() => refuseNestedAgentRun(mode, {})).not.toThrow();
		}
		// A validate run starts no agent: metadata checks still work from an agent's shell.
		expect(() => refuseNestedAgentRun('validate', nested)).not.toThrow();
	});

	test('a real nested CLI start is refused before it records a run', async () => {
		const projectDir = await testTempDir('aidd-nested-cli-');
		await mkdir(join(projectDir, '.aidd'), { recursive: true });
		const proc = Bun.spawn(
			[
				process.execPath,
				join(ROOT, 'cli/src/index.ts'),
				'--project-dir',
				projectDir,
				'--prompt',
				'x',
			],
			{
				// A minimal environment with HOME and USERPROFILE in the throwaway project: no aidd
				// config, no agent CLI sign-in and no provider key is reachable, so if the guard ever
				// regressed this child would fail to start an agent instead of running a paid session
				// (one did, against the unfixed code).
				env: {
					[AGENT_MARKER_ENV]: '1',
					HOME: projectDir,
					PATH: process.env.PATH ?? '',
					SystemRoot: process.env.SystemRoot ?? '',
					TEMP: process.env.TEMP ?? '',
					TMP: process.env.TMP ?? '',
					USERPROFILE: projectDir,
				},
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			},
		);
		const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
		expect(stderr).toContain('inside an aidd agent session');
		expect(code).not.toBe(0);
		expect(existsSync(join(projectDir, '.aidd', 'active-runs'))).toBe(false);
	});

	test("the test suite's own CLI fixtures are not treated as nested", () => {
		const env = withoutAgentMarker({ [AGENT_MARKER_ENV]: '1', PATH: 'x' });
		expect(env[AGENT_MARKER_ENV]).toBeUndefined();
		expect(env.PATH).toBe('x');
	});
});
