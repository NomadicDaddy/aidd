import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { evaluateFeatureValidation } from '../../shared/src/metadata/store/validation.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { cliRunEnv } from './_helpers/cli-run-env.ts';

const cliEntry = resolve(import.meta.dir, '../../cli/src/index.ts');

describe('--check-features roadmap validation', () => {
	for (const scenario of [
		{ name: 'missing roadmap', raw: null, exit: 0 },
		{
			name: 'keyed milestone object',
			raw: JSON.stringify({
				features: { 'feature-core': { milestone: 'v1.0' } },
				milestones: { 'v1.0': { priority: 1 } },
			}),
			exit: 0,
		},
		{ name: 'array milestones', raw: '{"milestones":[]}', exit: 7 },
		{
			name: 'array milestones with no features',
			raw: '{"milestones":[]}',
			exit: 7,
			empty: true,
		},
		{ name: 'invalid JSON', raw: '{"milestones":', exit: 7 },
	]) {
		test(
			scenario.name,
			async () => {
				const dir = await testTempDir('aidd-validate-roadmap-');
				const featurePath = join(dir, '.aidd/features/feature-core/feature.json');
				await mkdir(join(dir, '.aidd/features/feature-core'), { recursive: true });
				const feature = JSON.stringify({
					id: 'feature-core',
					passes: false,
					status: 'backlog',
				});
				const empty = 'empty' in scenario && scenario.empty;
				if (!empty) await writeFile(featurePath, feature);
				const roadmapPath = join(dir, '.aidd/roadmap.json');
				if (scenario.raw !== null) await writeFile(roadmapPath, scenario.raw);
				const child = Bun.spawn(
					[process.execPath, cliEntry, '--project-dir', dir, '--check-features'],
					{
						env: cliRunEnv('validate-roadmap'),
						stderr: 'pipe',
						stdout: 'pipe',
						windowsHide: true,
					},
				);
				const [stdout, stderr, exit] = await Promise.all([
					new Response(child.stdout).text(),
					new Response(child.stderr).text(),
					child.exited,
				]);
				expect(exit).toBe(scenario.exit);
				if (scenario.exit !== 0) {
					expect(stdout + stderr).toContain('roadmap.json');
					expect(stdout + stderr).toContain(
						scenario.name.startsWith('array milestones')
							? 'milestones'
							: 'Invalid JSON',
					);
					const ledger = await readFile(join(dir, '.aidd/runs.jsonl'), 'utf8');
					expect(ledger).toContain(
						`1 contract issue(s); ${empty ? 0 : 1} feature file(s) checked; roadmap.json unreadable`,
					);
					expect(ledger).not.toContain('invalid feature file(s)');
				}
				if (!empty) expect(await readFile(featurePath, 'utf8')).toBe(feature);
				expect(stdout + stderr).not.toMatch(/^Valid:\s+-/m);
				if (empty) {
					expect(stdout + stderr).toMatch(/^Valid:\s+0/m);
					expect(stdout + stderr).toMatch(/^Invalid:\s+0/m);
					expect(stdout + stderr).toContain('Roadmap:             invalid');
				}
				if (scenario.raw !== null)
					expect(await readFile(roadmapPath, 'utf8')).toBe(scenario.raw);
				else
					await expect(readFile(roadmapPath, 'utf8')).rejects.toMatchObject({
						code: 'ENOENT',
					});
			},
			30_000,
		);
	}

	test('a read failure is a validation issue, not an absent roadmap', async () => {
		const result = await evaluateFeatureValidation([], () => {
			throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
		});
		expect(result.valid).toBe(false);
		expect(result.issues).toEqual([
			{
				id: 'roadmap.json',
				message: 'roadmap.json could not be read: Permission denied',
				path: '.aidd/roadmap.json',
			},
		]);
	});
});
