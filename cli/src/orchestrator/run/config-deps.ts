import type { ResolvedConfig } from 'aidd-shared/config';

import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { panelAppUrl } from 'aidd-shared/metadata/app-address';

/** What a run takes from aidd's configuration. */
export interface ConfigDeps {
	/** aidd's data directory, where a rate limit with a reported reset rests its backend. */
	dataDir?: string;
	/** The web panel's address, set only when the run's project is aidd itself. */
	panelUrl?: string;
	scoringRoots?: readonly string[];
}

function resolveScoringRoots(config: ResolvedConfig): string[] {
	const roots = new Set<string>();
	if (config.applicationsRoot) roots.add(config.applicationsRoot);
	for (const root of config.web.allowedRoots) roots.add(root);
	return [...roots];
}

/**
 * The run's dependencies that its configuration decides.
 * @param config The resolved configuration.
 * @param projectDir The run's project.
 * @param rootDir The aidd checkout the run executes from.
 */
export function configDeps(
	config: ResolvedConfig,
	projectDir: string,
	rootDir: string,
): ConfigDeps {
	const scoringRoots = resolveScoringRoots(config);
	const { dataDir, hostname, port } = config.web;
	return {
		...(dataDir === undefined ? {} : { dataDir }),
		...(comparablePath(projectDir) === comparablePath(rootDir)
			? { panelUrl: panelAppUrl(hostname, port) }
			: {}),
		...(scoringRoots.length > 0 ? { scoringRoots } : {}),
	};
}
