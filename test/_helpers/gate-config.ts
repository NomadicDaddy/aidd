/**
 * The gate's config, scripts/smokestack/smokestack.json, as tests that check one step's wiring read
 * it. They read the file directly rather than through the runner's `--list --json`
 * (scripts/lib/gate-steps.ts), which needs a process per read and omits the cache blocks they check.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ConfigStep {
	cache: Record<string, unknown>;
	description: string;
	name: string;
	run: string[];
}

interface GateConfig {
	fast: { replace?: Record<string, { name: string; run: string[] }>; steps: string[] };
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

/** Why a step is never replayed, or null when the runner caches it. */
export function uncacheableReason(name: string): null | string {
	const reason = qcStep(name).cache['uncacheable'];
	return typeof reason === 'string' ? reason : null;
}
