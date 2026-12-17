import type { ResolvedConfig } from 'aidd-shared/config';

import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { prepareSkillRun } from '../../cli/src/skill-run.ts';
import { parseArgs } from '../../shared/src/args/index.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A skill is read again when its run starts, which can be long after the web app checked it
// (worktree-hold-launch-and-recipe-steps criterion 2).

const HELD = ['--worktree', '--hold'];

async function queued(flags: string[]) {
	const rootDir = await testTempDir('aidd-held-skill-');
	const write = (extra = '') =>
		Bun.write(
			join(rootDir, 'skills/tidy/SKILL.md'),
			`---\nname: tidy\ndescription: d\nmetadata:\n    aidd-category: general\n${extra}---\n\n# Tidy\n`,
		);
	await write();
	const args = parseArgs(['--project-dir', rootDir, '--skill', 'tidy', ...flags]);
	const web = { dataDir: join(rootDir, 'data') };
	const config = { projectDir: rootDir, web } as unknown as ResolvedConfig;
	return { args, start: () => prepareSkillRun(args, config, rootDir), write };
}

describe('a held skill run whose skill changed while it was queued', () => {
	test('starts when the skill still keeps its work in the project', async () => {
		const { args, start } = await queued(HELD);
		expect((await start())?.driver.driverId).toBe('tidy');
		expect(args.customPrompt).toContain('Tidy');
	});

	test.each([
		['    aidd-outside-project: publishes the work\n', 'publishes the work'],
		['    aidd-run: audit\n    aidd-run-audits: HYGIENE\n', 'is an audit'],
	])('is refused before anything is set up: %j', async (extra, reason) => {
		const { args, start, write } = await queued(HELD);
		await write(extra);
		await expect(start()).rejects.toThrow(
			`skill 'tidy' ${reason}, so a run with --hold can't use it`,
		);
		expect(args.customPrompt).toBeUndefined();
		expect(args.auditMode).toBe(false);
	});

	test('runs as before without a hold', async () => {
		const { start, write } = await queued([]);
		await write('    aidd-outside-project: publishes the work\n');
		expect((await start())?.driver.driverId).toBe('tidy');
	});
});
