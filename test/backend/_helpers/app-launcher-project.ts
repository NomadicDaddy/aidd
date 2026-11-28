import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { AppLauncherService } from '../../../backend/src/services/appLauncher/launcher.ts';

import { HttpError } from '../../../backend/src/services/errors.ts';

// Shared by the app launcher tests: the web config a ProjectService needs, a generic project whose
// dev script runs until it is stopped, and the teardown that drains a launched child before the
// test's database closes (remediation-20261122-app-launcher-test-closes-database-under-exit-handler).

export function webProjectConfig(root: string) {
	return {
		allowRemote: false,
		allowedOrigins: [],
		allowedRoots: [root],
		dataDir: resolve(root, 'data'),
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules'],
		maxConcurrentRuns: 2,
		maxConcurrentRunsPerProject: 2,
		autoChainLimit: 3,
		autoChainRuns: false,
		useWorktrees: false,
		port: 3210,
		spernakitFleetManifest: null,
		spernakitInitScript: null,
		spernakitTemplateRef: null,
		showSpernakitProject: false,
		spernakitTemplateRepo: 'NomadicDaddy/spernakit',
		templates: [],
		traceDataMovement: true,
	};
}

/** A generic project whose `bun run dev` writes its pid and then runs until it is stopped. */
export async function writeLongRunningProject(projectDir: string): Promise<void> {
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	await Bun.write(
		join(projectDir, 'package.json'),
		JSON.stringify(
			{ name: 'demo-generic-app', scripts: { dev: 'bun dev-script.ts' } },
			null,
			'\t',
		),
	);
	await Bun.write(
		join(projectDir, 'dev-script.ts'),
		[
			"import { writeFileSync } from 'node:fs';",
			"import { join } from 'node:path';",
			"writeFileSync(join(process.cwd(), 'dev-marker.txt'), String(process.pid), 'utf8');",
			'setInterval(() => {}, 1000);',
		].join('\n'),
	);
}

/**
 * Teardown for a test whose service may have launched a child: stop() waits for that child's exit
 * handling, also when its row already reads stopped or crashed, so no status write outlives the
 * database. A project with no launch row (a test that failed before starting) is nothing to drain.
 * @param service The test's launcher.
 * @param projectId The project it may have launched.
 */
export async function drainLaunch(service: AppLauncherService, projectId: string): Promise<void> {
	try {
		await service.stop(projectId);
	} catch (err) {
		if (!(err instanceof HttpError) || err.status !== 404) throw err;
	}
}
