/**
 * The gate's config, scripts/smokestack/smokestack.json, as tests that check one step's wiring read
 * it. They read the file directly rather than through the runner's `--list --json`
 * (scripts/lib/gate-steps.ts), which needs a process per read and omits the cache blocks they check.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseStepCache } from '../../scripts/smokestack/lib/smokestack/cache-config.ts';
import { collectInputs } from '../../scripts/smokestack/lib/smokestack/cache-inputs.ts';

export interface ConfigStep {
	cache: Record<string, unknown>;
	description: string;
	name: string;
	run: string[];
}

/** What the fast gate runs in a step's place, with a cache of its own if it names one. */
interface FastReplacement {
	cache?: Record<string, unknown>;
	name: string;
	run: string[];
}

interface GateConfig {
	fast: { replace?: Record<string, FastReplacement>; steps: string[] };
	qc: { steps: ConfigStep[] };
}

const CONFIG_PATH = join(import.meta.dir, '..', '..', 'scripts', 'smokestack', 'smokestack.json');

export function gateConfig(): GateConfig {
	return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as GateConfig;
}

export function qcSteps(): ConfigStep[] {
	return gateConfig().qc.steps;
}

export function qcStepNames(): string[] {
	return qcSteps().map((step) => step.name);
}

export function qcStep(name: string): ConfigStep {
	const step = qcSteps().find((candidate) => candidate.name === name);
	if (step === undefined) throw new Error(`no qc step is named ${name}`);
	return step;
}

/** The globs a cached step names as its inputs; empty for an uncacheable step. */
export function stepInputs(name: string): string[] {
	const inputs = qcStep(name).cache['inputs'];
	return Array.isArray(inputs) ? inputs.filter((input) => typeof input === 'string') : [];
}

/**
 * The files under root the gate hashes for a cached step, by the gate's own walk. Matching the
 * globs instead would accept dot entries, which the walk's `**` skips (Morticia #112561).
 */
export async function hashedInputs(name: string, root: string): Promise<Set<string>> {
	return hashedBy(name, qcStep(name).cache, root);
}

/** The same for what the fast gate runs in the step's place. */
export async function fastHashedInputs(name: string, root: string): Promise<Set<string>> {
	return hashedBy(name, gateConfig().fast.replace?.[name]?.cache ?? {}, root);
}

async function hashedBy(
	name: string,
	block: Record<string, unknown>,
	root: string,
): Promise<Set<string>> {
	const cache = parseStepCache(block, name);
	if (cache.state !== 'cached') throw new Error(`${name} is not a cached step`);
	return new Set(await collectInputs(root, cache, new Map()));
}

/** Why a step is never replayed, or null when the runner caches it. */
export function uncacheableReason(name: string): null | string {
	const reason = qcStep(name).cache['uncacheable'];
	return typeof reason === 'string' ? reason : null;
}
