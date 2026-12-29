import { writeFileAtomic } from 'aidd-shared/lib/atomicWrite';
import { sessionPin } from 'aidd-shared/runs/held-session';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { ReportBuilder } from './reportBuilder.ts';

import { summarizeSessionOutcome } from './outcomeSummary.ts';
import {
	RUNTIME_GITIGNORE,
	runtimeGitignorePath,
	sessionMetricsFilePath,
} from './sessionMetricsPath.ts';

// Terminal session fields, supplied at session end so the dump reflects the final state
// even though it is written *before* finishSession persists that state (so consumers can
// never observe a completed session whose dump is missing). Omitted for the mid-session
// refresh after each top-level step, where the live 'running' row is used as-is.
export interface SessionMetricsTerminal {
	completedAt: number;
	errorMessage: null | string;
	status: string;
}

// What the session came to, for whoever reports on it. Only the write that ends the session has it,
// so a reader never takes a running session for a finished one.
async function outcomeFields(
	report: ReportBuilder,
	sessionId: string,
	terminal: SessionMetricsTerminal | undefined,
): Promise<{ outcome?: string; outcomeReason?: string; parkedRecords?: string[] }> {
	if (terminal === undefined) return {};
	const outcome = await report.outcomeOnEnding(sessionId, terminal);
	if (outcome === undefined) return {};
	return {
		outcome: outcome.kind,
		outcomeReason: outcome.reason,
		...(outcome.parkedRecords.length > 0 ? { parkedRecords: outcome.parkedRecords } : {}),
	};
}

// The branch the session's work is held on, so a report can say what is waiting for review and where.
async function heldField(projectDir: string, sessionId: string): Promise<{ held?: object }> {
	const pin = await sessionPin(projectDir, sessionId).catch(() => undefined);
	if (pin === undefined) return {};
	const { branch, dir, head, runId } = pin;
	return { held: { branch, head, mergeStatus: 'held', runId, worktree: dir } };
}

// Writes .aidd/runtime/pipeline-sessions/<id>/metrics.json so a report step (e.g.
// new-app-from-idea's first-session report) can read per-step timings and outcomes without
// DB access. Called after each top-level step (live 'running' state) and once more at
// session end with the terminal override. Best-effort and backend-written, so it bypasses
// the metadata-only write guard (which only governs agent runs). Lives under .aidd/,
// already allowlisted.
//
// Consumers are handed the exact path via the {sessionMetricsPath} step parameter, never a
// glob: two pipelines running in one project each refresh their own file, so picking the
// most recently modified one can silently summarize the wrong session.
export async function dumpSessionMetrics(
	report: ReportBuilder,
	sessionId: string,
	projectDir: string,
	terminal?: SessionMetricsTerminal,
): Promise<void> {
	try {
		// A project that was deleted or moved must not come back as a folder with only this in it.
		if (!existsSync(projectDir)) return;
		const built = await report.getReport(sessionId);
		if (!built) return;
		const completedAt = terminal?.completedAt ?? built.session.completedAt;
		// producedArtifacts / failedStepNames let a report consumer see what survived a
		// partial-failure session (which steps still produced value, which ones failed)
		// without re-deriving it from the raw step list. baseOk is irrelevant here — only
		// the artifact/failure lists are read from the summary, not its status.
		const outcome = summarizeSessionOutcome(true, built.stepResults);
		const payload = {
			completedAt,
			durationMs:
				completedAt !== null
					? completedAt - built.session.startedAt
					: built.session.durationMs,
			failedStepNames: outcome.failedStepNames,
			...(await heldField(projectDir, sessionId)),
			...(await outcomeFields(report, sessionId, terminal)),
			producedArtifacts: outcome.producedArtifacts,
			recipeId: built.session.recipeId,
			recipeName: built.session.recipeName,
			sessionId,
			startedAt: built.session.startedAt,
			status: terminal?.status ?? built.session.status,
			// Attempt identity travels with each step entry: a retried step contributes one entry
			// per attempt, and without these two fields a consumer sees two same-named entries
			// with different outcomes and no way to tell which one decided the step.
			steps: built.stepResults.map((step) => ({
				attemptKind: step.attemptKind,
				attemptNumber: step.attemptNumber,
				depth: step.depth,
				durationMs: step.durationMs,
				errorMessage: step.errorMessage,
				name: step.stepName,
				runId: step.runId,
				status: step.status,
				stepType: step.stepType,
			})),
		};
		const target = sessionMetricsFilePath(projectDir, sessionId);
		await mkdir(dirname(target), { recursive: true });
		// 'wx' writes it once and leaves an existing one alone; a failure there must not cost the
		// metrics themselves.
		await writeFile(runtimeGitignorePath(projectDir), RUNTIME_GITIGNORE, {
			encoding: 'utf8',
			flag: 'wx',
		}).catch(() => undefined);
		// Swapped in whole, so a reader such as aidd-run-watch doesn't find it empty or half-written.
		// Windows refuses the swap while a reader has the file open; written in place, the result is
		// there at least.
		const text = JSON.stringify(payload, null, '\t');
		await writeFileAtomic(target, text).catch(() => writeFile(target, text, 'utf8'));
	} catch {
		// Best-effort instrumentation; never fail a session over its metrics dump.
	}
}
