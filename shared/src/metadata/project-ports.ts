// Where a project's own files say its app listens. Shared, so a run started from a terminal looks for
// the app's address exactly where the web panel does.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { detectProjectStack } from './project-stack.ts';
import { readJsonIfPresent } from './read-if-present.ts';
import { gatherRuntimePorts, isTcpPort, type ProjectPorts } from './runtime-ports.ts';

interface RawConfigShape {
	backendPort?: unknown;
	frontendPort?: unknown;
	port?: unknown;
	server?: { backendPort?: unknown; frontendPort?: unknown };
	web?: { port?: unknown };
}

interface DefaultsJson {
	app?: { slug?: unknown };
}

function extractPorts(cfg: RawConfigShape): null | ProjectPorts {
	const backendCandidate =
		typeof cfg.server?.backendPort === 'number'
			? cfg.server.backendPort
			: typeof cfg.backendPort === 'number'
				? cfg.backendPort
				: typeof cfg.port === 'number'
					? cfg.port
					: null;
	const frontendCandidate =
		typeof cfg.server?.frontendPort === 'number'
			? cfg.server.frontendPort
			: typeof cfg.frontendPort === 'number'
				? cfg.frontendPort
				: typeof cfg.web?.port === 'number'
					? cfg.web.port
					: null;
	const backendPort = isTcpPort(backendCandidate) ? backendCandidate : null;
	const frontendPort = isTcpPort(frontendCandidate) ? frontendCandidate : null;
	if (backendPort !== null || frontendPort !== null) {
		return { backendPort, frontendPort };
	}
	return null;
}

/**
 * Scan `config/*.json` for any file containing port configuration.
 * Skips known non-config files (config-schema.json, example.json).
 * @param configDir
 * @returns The extracted ports or null if none found.
 */
async function scanConfigDirForPorts(configDir: string): Promise<null | ProjectPorts> {
	let entries: string[];
	try {
		entries = await readdir(configDir);
	} catch {
		return null;
	}
	const skipNames = new Set(['config-schema.json', 'example.json']);
	for (const name of entries) {
		if (!name.endsWith('.json') || skipNames.has(name)) continue;
		const cfg = await readJsonIfPresent<RawConfigShape>(join(configDir, name));
		if (!cfg) continue;
		const ports = extractPorts(cfg);
		if (ports) return ports;
	}
	return null;
}

/**
 * Resolve the spernakit app slug from `backend/src/config/defaults.json`
 * so we can find `config/{slug}.json` when the directory name differs.
 * @param projectDir
 * @returns The resolved slug or null.
 */
async function resolveSpernakitSlug(projectDir: string): Promise<null | string> {
	const defaults = await readJsonIfPresent<DefaultsJson>(
		join(projectDir, 'backend', 'src', 'config', 'defaults.json'),
	);
	if (defaults?.app?.slug && typeof defaults.app.slug === 'string') {
		return defaults.app.slug;
	}
	return null;
}

export async function gatherPorts(projectDir: string): Promise<null | ProjectPorts> {
	const dirSlug = (projectDir.split(/[\\/]/).pop() ?? '')
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '-');

	// Primary candidates: config/{dirSlug}.json and config.json
	const primaryCandidates = [
		join(projectDir, 'config', `${dirSlug}.json`),
		join(projectDir, 'config.json'),
	];
	for (const path of primaryCandidates) {
		const cfg = await readJsonIfPresent<RawConfigShape>(path);
		if (!cfg) continue;
		const ports = extractPorts(cfg);
		if (ports) return ports;
	}

	// Spernakit fallback: resolve slug from defaults.json
	const spernakitSlug = await resolveSpernakitSlug(projectDir);
	if (spernakitSlug && spernakitSlug !== dirSlug) {
		const cfg = await readJsonIfPresent<RawConfigShape>(
			join(projectDir, 'config', `${spernakitSlug}.json`),
		);
		if (cfg) {
			const ports = extractPorts(cfg);
			if (ports) return ports;
		}
	}

	// Broad fallback: scan any config/*.json for port fields.
	const configPorts = await scanConfigDirForPorts(join(projectDir, 'config'));
	if (configPorts) return configPorts;
	return gatherRuntimePorts(projectDir, await detectProjectStack(projectDir));
}
