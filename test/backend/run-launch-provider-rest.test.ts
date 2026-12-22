import type { ResolvedConfig } from 'aidd-shared/config';

import { writeProviderRest } from 'aidd-shared/provider-rest/store';
import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { join } from 'node:path';

import { runs } from '../../backend/src/db/schema.ts';
import { ProviderRestingError } from '../../backend/src/services/errors.ts';
import { makeProject, makeService } from './_helpers/admission-harness.ts';
import { type HeldRuns, withHeldRuns } from './_helpers/held-runs.ts';
import { allowLoadedMachine } from './_helpers/wait-for-state.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// The harness config's default backend is native; resting it is what every case here turns on.
// Each case names the substitutes its config allows; with none named, config leaves the key out.
async function withRestingNative(
	body: (input: {
		db: ReturnType<typeof makeService>['db'];
		projectDir: string;
		service: ReturnType<typeof makeService>['service'];
		held: HeldRuns;
	}) => Promise<void>,
	substitutes?: ResolvedConfig['providerRestSubstitutes'],
): Promise<void> {
	await withHeldRuns({ prefix: 'aidd-launch-rest-' }, async ({ held, rootDir, workspace }) => {
		const dataDir = join(workspace, 'data');
		const now = Date.now();
		await writeProviderRest(dataDir, {
			backend: 'native',
			reason: 'quota',
			source: 'manual',
			setAt: new Date(now).toISOString(),
			until: new Date(now + 30 * 60_000).toISOString(),
		});
		const projectDir = await makeProject(workspace);
		const { db, service, sqlite } = makeService({
			allowedRoot: workspace,
			config: substitutes === undefined ? {} : { providerRestSubstitutes: substitutes },
			dataDir,
			rootDir,
		});
		try {
			await body({ db, projectDir, service, held });
		} finally {
			service.markDisposed();
			sqlite.close();
		}
	});
}

allowLoadedMachine();

describe('web launch under provider rest', () => {
	test('a standing launch with no substitute allowed is refused before any run exists', async () => {
		await withRestingNative(async ({ db, projectDir, service }) => {
			let refused: unknown;
			try {
				await service.launchRun(
					{ projectDir },
					{ initiator: 'automatic', launcher: TEST_LAUNCHER },
				);
			} catch (error) {
				refused = error;
			}
			expect(refused).toBeInstanceOf(ProviderRestingError);
			if (!(refused instanceof ProviderRestingError)) return;
			expect(refused.status).toBe(409);
			expect(refused.details).toMatchObject({
				alternative: null,
				backend: 'native',
				reason: 'quota',
			});
			expect(refused.message).toContain('no substitute is allowed for native');
			expect(await db.select().from(runs).all()).toEqual([]);
		});
	});

	test('a standing launch moves to an allowed substitute, records why, and tells the CLI not to decide again', async () => {
		await withRestingNative(
			async ({ db, projectDir, service, held }) => {
				const run = await service.launchRun(
					{ projectDir },
					{ initiator: 'automatic', launcher: TEST_LAUNCHER },
				);
				await held.waitForSpawned(1);
				const row = await db.select().from(runs).where(eq(runs.id, run.id)).get();
				expect(row?.backend).toBe('codex');
				expect(row?.backendSubstitution).toStartWith(
					'codex, substituted for native: resting until ',
				);
				const args = JSON.parse(row?.commandArgsJson ?? '[]') as string[];
				expect(args[args.indexOf('--cli') + 1]).toBe('codex');
				expect(args).toContain('--ignore-rest');
			},
			{ native: ['codex'] },
		);
	});

	test('a person who picked the resting backend is refused before any run exists', async () => {
		await withRestingNative(
			async ({ db, projectDir, service }) => {
				let refused: unknown;
				try {
					await service.launchRun(
						{ backend: 'native', projectDir },
						{ backendChoice: 'person', initiator: 'operator', launcher: TEST_LAUNCHER },
					);
				} catch (error) {
					refused = error;
				}
				expect(refused).toBeInstanceOf(ProviderRestingError);
				if (!(refused instanceof ProviderRestingError)) return;
				expect(refused.status).toBe(409);
				expect(refused.details.alternative).toBe('codex');
				expect(refused.details.backend).toBe('native');
				expect(await db.select().from(runs).all()).toEqual([]);
			},
			{ native: ['codex'] },
		);
	});

	// Preservation: holds before and after the change, so it asserts only the refusal itself and
	// leaves the setting out of config entirely.
	test('a person who picked the resting backend is refused, with nothing configured', async () => {
		await withRestingNative(async ({ db, projectDir, service }) => {
			let refused: unknown;
			try {
				await service.launchRun(
					{ backend: 'native', projectDir },
					{ backendChoice: 'person', initiator: 'operator', launcher: TEST_LAUNCHER },
				);
			} catch (error) {
				refused = error;
			}
			expect(refused).toBeInstanceOf(ProviderRestingError);
			if (!(refused instanceof ProviderRestingError)) return;
			expect(refused.status).toBe(409);
			expect(refused.details.backend).toBe('native');
			expect(refused.details.reason).toBe('quota');
			expect(await db.select().from(runs).all()).toEqual([]);
		});
	});

	test('run anyway starts the resting backend with no substitution recorded', async () => {
		await withRestingNative(async ({ db, projectDir, service, held }) => {
			const run = await service.launchRun(
				{ backend: 'native', ignoreRest: true, projectDir },
				{ backendChoice: 'person', initiator: 'operator', launcher: TEST_LAUNCHER },
			);
			await held.waitForSpawned(1);
			const row = await db.select().from(runs).where(eq(runs.id, run.id)).get();
			expect(row?.backend).toBe('native');
			expect(row?.backendSubstitution).toBeNull();
		});
	});
});
