import type { AgentEvent, CLIBackend, PromptInput } from 'aidd-shared/backends/types';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveRunPlan } from '../../../cli/src/plan/resolve.ts';
import { parseArgs } from '../../../shared/src/args/index.ts';
import { removeTempTree } from '../../../shared/src/lib/remove-temp-tree.ts';
import { config } from './orchestrator-fixture.ts';

// Shared by the consolidation-guard suites: a project holding findings in each state the guard
// distinguishes, a consolidate-features plan, and a scripted agent that edits records the way a
// real one does, on disk and outside the store.

/** Open when the run starts: folding it away is the violation. */
export const OPEN = 'remediation-open-finding';
/** Completed and passing when the run starts: folding it away is allowed. */
export const DONE = 'remediation-done-finding';
/** In progress and not passing: setting passes alone is the violation. */
export const WORKING = 'remediation-working-finding';
/** A capability record whose name starts with audit-, not a finding: the guard ignores it. */
export const CAPABILITY = 'audit-logs';

export async function seedFindings(store: FileAiddStore): Promise<void> {
	await store.writeFeature({ id: OPEN, passes: false, status: 'backlog', title: 'Open finding' });
	await store.writeFeature({
		id: DONE,
		notes: ['Resolved: fixed at its source.'],
		passes: true,
		status: 'completed',
		title: 'Done finding',
	});
	await store.writeFeature({
		id: WORKING,
		passes: false,
		status: 'in_progress',
		title: 'Working finding',
	});
	await store.writeFeature({
		id: CAPABILITY,
		passes: false,
		status: 'backlog',
		title: 'Audit logs',
	});
}

export function consolidationPlan(projectDir: string, timeoutSeconds = 3600, extra: string[] = []) {
	const args = parseArgs([
		'--project-dir',
		projectDir,
		'--cli',
		'native',
		'--skill',
		'consolidate-features',
		'--skill-intent',
		'apply-changes',
		...extra,
	]);
	args.customPrompt = 'Fold the completed findings into their sources.';
	return resolveRunPlan(args, { ...config, maxIterations: 1, timeoutSeconds });
}

export function featurePath(projectDir: string, id: string): string {
	return join(projectDir, '.aidd', 'features', id, 'feature.json');
}

/** What an agent folding a record does: the whole directory goes. */
export async function removeRecord(projectDir: string, id: string): Promise<void> {
	await removeTempTree(join(projectDir, '.aidd', 'features', id));
}

export async function editRecord(
	projectDir: string,
	id: string,
	change: Record<string, unknown>,
): Promise<void> {
	const path = featurePath(projectDir, id);
	const record = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
	await writeFile(path, `${JSON.stringify({ ...record, ...change }, null, '\t')}\n`);
}

/** A directive agent that edits records first, then reports it is done. */
export class ScriptedAgent implements CLIBackend {
	readonly name = 'native' as const;
	readonly idleDefaults = { killMs: 20, nudgeMs: 10 };
	private readonly act: (input: PromptInput) => Promise<void>;
	private readonly hangAfterResult: boolean;

	constructor(act: (input: PromptInput) => Promise<void>, hangAfterResult = false) {
		this.act = act;
		this.hangAfterResult = hangAfterResult;
	}

	async *runPrompt(input: PromptInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
		await this.act(input);
		yield { chunk: 'AIDD_RESULT: {"directiveCompleted":true}', type: 'assistant_text' };
		if (this.hangAfterResult) {
			await new Promise<void>((resolve) => {
				if (signal.aborted) resolve();
				signal.addEventListener('abort', () => resolve(), { once: true });
			});
			return;
		}
		yield { exitCode: 0, filesModified: [], type: 'done' };
	}
}

export interface LedgerLine {
	completedFeatures: string[];
	consolidationGuardViolations?: { directory: string; kind: string }[];
	exitCode: number;
	runId: string;
	stopReason: string;
	summary: string;
}

export async function lastLedgerLine(projectDir: string): Promise<LedgerLine> {
	const ledger = await readFile(join(projectDir, '.aidd', 'runs.jsonl'), 'utf8');
	return JSON.parse(ledger.trim().split('\n').at(-1) ?? '{}') as LedgerLine;
}

export function bundleDir(projectDir: string, runId: string): string {
	return join(projectDir, '.aidd', 'reports', 'consolidation-guard', runId);
}

export interface GuardSummary {
	violations: { directory: string; kind: string }[];
}

export async function readBundle(dir: string): Promise<{ files: string[]; summary: GuardSummary }> {
	const files = (await readdir(dir)).sort();
	const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8')) as GuardSummary;
	return { files, summary };
}
