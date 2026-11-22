import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import { evaluateFeatureValidation } from '../../shared/src/metadata/store/validation.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { cliRunEnv } from './_helpers/cli-run-env.ts';

// A record whose feature.json exists but will not load used to vanish from validation: setting a
// blockingContext to null made --check-features report 260 valid of 260 for a 261-record backlog,
// with only a "no longer exists" roadmap warning to show for it (#50327). It must count as invalid.

const cliEntry = resolve(import.meta.dir, '../../cli/src/index.ts');

async function project(): Promise<string> {
	const dir = await testTempDir('aidd-validate-read-failures-');
	for (const id of ['feature-core', 'feature-broken']) {
		await mkdir(join(dir, '.aidd/features', id), { recursive: true });
		const record: Record<string, unknown> = { id, passes: false, status: 'backlog' };
		if (id === 'feature-broken') record['blockingContext'] = null;
		await writeFile(join(dir, '.aidd/features', id, 'feature.json'), JSON.stringify(record));
	}
	// A folder with no feature.json is scaffolding, not a broken record.
	await mkdir(join(dir, '.aidd/features', 'scratch-folder'), { recursive: true });
	await writeFile(
		join(dir, '.aidd/roadmap.json'),
		JSON.stringify({
			features: {
				'feature-broken': { milestone: 'v1.0' },
				'feature-core': { milestone: 'v1.0' },
				'feature-gone': { milestone: 'v1.0' },
			},
			milestones: { 'v1.0': { priority: 1 } },
		}),
	);
	return dir;
}

describe('a feature.json that will not load', () => {
	test('is an invalid record in validateFeatures, not a deletion', async () => {
		const store = new FileAiddStore(await project());
		const result = await store.validateFeatures();
		expect(result.total).toBe(2);
		expect(result.valid).toBe(false);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toMatchObject({
			id: 'feature-broken',
			path: '.aidd/features/feature-broken/feature.json',
		});
		expect(result.issues[0]?.message).toStartWith('feature.json could not be loaded: ');
		expect(result.issues[0]?.message).toContain('blockingContext');
		expect(result.issues[0]?.message).not.toContain('\n');
		// Only the directory that is really gone is reported as stale.
		expect(result.warnings?.map((warning) => warning.id)).toEqual(['feature-gone']);
	});

	test('stays out of listFeatures and is named by listFeatureReadFailures', async () => {
		const store = new FileAiddStore(await project());
		expect((await store.listFeatures()).map((feature) => feature.id)).toEqual(['feature-core']);
		const failures = await store.listFeatureReadFailures();
		expect(failures.map((failure) => failure.directory)).toEqual(['feature-broken']);
	});

	test('fails --check-features and is counted', async () => {
		const dir = await project();
		const child = Bun.spawn(
			[process.execPath, cliEntry, '--project-dir', dir, '--check-features'],
			{
				env: cliRunEnv('validate-read-failures'),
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
		const output = stdout + stderr;
		expect(exit).not.toBe(0);
		expect(output).toMatch(/^Total files:\s+2$/m);
		expect(output).toMatch(/^Valid:\s+1$/m);
		expect(output).toMatch(/^Invalid:\s+1$/m);
		expect(output).toContain('feature-broken');
		expect(output).not.toContain(
			'feature-broken: roadmap.json references a feature directory that no longer exists',
		);
	}, 30_000);

	test('evaluateFeatureValidation counts read failures it is given', async () => {
		const result = await evaluateFeatureValidation(
			[],
			() => Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })),
			[{ directory: 'feature-broken', message: 'Unexpected token\n  in JSON' }],
		);
		expect(result).toEqual({
			issues: [
				{
					id: 'feature-broken',
					message: 'feature.json could not be loaded: Unexpected token in JSON',
					path: '.aidd/features/feature-broken/feature.json',
				},
			],
			total: 1,
			valid: false,
		});
	});
});
