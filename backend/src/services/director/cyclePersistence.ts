import type {
	DirectAiMeta,
	DirectorCycleArtifacts,
	DirectorCycleAutoLaunch,
	DirectorCycleRecord,
	DirectorCycleStage,
	DirectorInputCoverage,
	DirectorOutput,
} from 'aidd-shared';

import { normalizeLaunched, toDirectorInputCoverage } from 'aidd-shared';
import { and, desc, eq } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { DbCommands } from '../../db/commands.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';
import type {
	ActiveCycleState,
	DirectorConfigProvider,
	DirectorOutputStatus,
	FleetSummary,
} from './types.ts';

import { withSqliteRetry } from '../../db/retry.ts';
import { runs } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { buildAutoLaunchDecision } from './autoLaunchDecision.ts';
import { type DirectorChatService } from './chatService.ts';
import { dropFreshCoverageSuggestions } from './fleetSummaryService.ts';
import { isDirectorOutput, SUGGESTION_DEDUP_WINDOW_MS } from './helpers.ts';
import { capSuggestions, stampSuggestionRanks } from './suggestionRank.ts';

const DIRECTOR_MISSING_MARKER = 'director_output_missing';
const DIRECTOR_INVALID_MARKER = 'director_output_invalid';

type CycleRunRow = typeof runs.$inferSelect;

export interface CyclePersistenceDeps {
	chatService: DirectorChatService;
	commands: DbCommands;
	db: WebDatabase;
	getConfig: DirectorConfigProvider;
	hub: WebSocketHub;
}

// The three files a cycle leaves in the director directory, named here and nowhere else: the
// executor writing them, the service seeding the fleet summary, and the reconciler reading them
// back after a restart all derive the paths from this one function.
export function cycleArtifactPaths(
	cycleDir: string,
	cycleId: string,
): { contextPath: string; fleetSummaryPath: string; outputPath: string } {
	return {
		contextPath: join(cycleDir, `${cycleId}-context.json`),
		fleetSummaryPath: join(cycleDir, `${cycleId}-fleet-summary.json`),
		outputPath: join(cycleDir, `${cycleId}-output.json`),
	};
}

function cycleArtifacts(
	getConfig: DirectorConfigProvider,
	cycleId: string,
): DirectorCycleArtifacts {
	const cycleDir = join(getConfig().web.dataDir, 'director');
	const { contextPath, fleetSummaryPath, outputPath } = cycleArtifactPaths(cycleDir, cycleId);
	return {
		contextExists: existsSync(contextPath),
		contextPath,
		fleetSummaryExists: existsSync(fleetSummaryPath),
		fleetSummaryPath,
		outputExists: existsSync(outputPath),
		outputPath,
	};
}

// Written as one JSON document by the auto-launcher and read back whole. A row from before the
// column existed is NULL, and so is a cycle the launcher never considered; both mean the same thing
// to a reader, which is why neither is invented into an empty record here. An unparseable value is
// treated the same way rather than thrown: a cycle's history must stay readable. Launch entries are
// narrowed on the way out, because a row older than recipe auto-launch has no discriminant.
function parseAutoLaunch(value: null | string | undefined): DirectorCycleAutoLaunch | null {
	if (!value) return null;
	try {
		const parsed = JSON.parse(value) as DirectorCycleAutoLaunch;
		if (!Array.isArray(parsed.launched) || !Array.isArray(parsed.skipped)) return null;
		return { ...parsed, launched: parsed.launched.map(normalizeLaunched) };
	} catch {
		return null;
	}
}

export function toCycleRecord(
	row: {
		autoLaunch?: null | string;
		completedAt: null | number;
		failureReason?: null | string;
		fleetHealthScore: null | number;
		id: string;
		inputCoverage?: null | string;
		startedAt: number;
		status: string;
		totalSuggestions: null | number;
	},
	getConfig: DirectorConfigProvider,
	activeStages: Map<string, ActiveCycleState>,
): DirectorCycleRecord {
	const status = cycleStatus(row.status);
	const activeState = activeStages.get(row.id);
	return {
		artifacts: cycleArtifacts(getConfig, row.id),
		autoLaunch: parseAutoLaunch(row.autoLaunch),
		completedAt: row.completedAt,
		directAiMeta: activeState?.directAiMeta ?? null,
		failureReason: status === 'failed' ? (row.failureReason ?? null) : null,
		fleetHealthScore: row.fleetHealthScore,
		id: row.id,
		inputCoverage: status === 'completed' ? toDirectorInputCoverage(row.inputCoverage) : null,
		stage: cycleStage(row, status, activeStages, getConfig),
		startedAt: row.startedAt,
		status,
		totalSuggestions: row.totalSuggestions ?? 0,
	};
}

function cycleStatus(status: string): DirectorCycleRecord['status'] {
	if (status === 'completed' || status === 'failed' || status === 'running') return status;
	return 'failed';
}

function cycleStage(
	row: { id: string; status: string },
	status: DirectorCycleRecord['status'],
	activeStages: Map<string, ActiveCycleState>,
	getConfig: DirectorConfigProvider,
): DirectorCycleStage {
	if (status === 'completed') return 'completed';
	if (status === 'failed') return 'failed';
	const activeState = activeStages.get(row.id);
	if (activeState) return activeState.stage;
	const artifacts = cycleArtifacts(getConfig, row.id);
	if (artifacts.outputExists) return 'persisting_results';
	if (artifacts.contextExists) return 'running_backend';
	if (artifacts.fleetSummaryExists) return 'writing_context';
	return 'starting';
}

export async function readFleetSummary(path: string): Promise<FleetSummary | undefined> {
	try {
		const text = await readFile(path, 'utf8');
		return JSON.parse(text) as FleetSummary;
	} catch {
		return undefined;
	}
}

export async function readCycleOutput(
	outputPath: string,
): Promise<{ output: DirectorOutput | undefined; outputStatus: DirectorOutputStatus }> {
	let text: string;
	try {
		text = await readFile(outputPath, 'utf8');
	} catch {
		return { output: undefined, outputStatus: 'missing' };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { output: undefined, outputStatus: 'invalid' };
	}
	if (!isDirectorOutput(parsed)) {
		return { output: undefined, outputStatus: 'invalid' };
	}
	// CLI mode director writes the file with a marker in
	// fleetSummary.crossProjectPatterns when its inner resolution failed.
	const patterns = parsed.fleetSummary.crossProjectPatterns ?? [];
	if (patterns.includes(DIRECTOR_MISSING_MARKER)) {
		return { output: parsed, outputStatus: 'missing' };
	}
	if (patterns.includes(DIRECTOR_INVALID_MARKER)) {
		return { output: parsed, outputStatus: 'invalid' };
	}
	return { output: parsed, outputStatus: 'ok' };
}

export async function findCycleRun(
	db: WebDatabase,
	cycleId: string,
): Promise<CycleRunRow | undefined> {
	const rows = await db
		.select()
		.from(runs)
		.where(and(eq(runs.directorCycleId, cycleId)))
		.orderBy(desc(runs.startedAt))
		.limit(1);
	return rows[0];
}

export async function persistCycleResult(
	deps: CyclePersistenceDeps,
	cycleId: string,
	fleetSummary: FleetSummary,
	output: DirectorOutput | undefined,
	exitCode: number,
	outputStatus: DirectorOutputStatus | undefined,
	failureReason?: null | string,
	inputCoverage: DirectorInputCoverage | null = null,
): Promise<void> {
	const createdAt = Date.now();
	const cycleFailed = exitCode !== 0 || (outputStatus !== undefined && outputStatus !== 'ok');
	// The last point where both ends are in hand: the ranked work list this cycle was given and
	// the suggestions it produced from it. After this the rank is a column, not a derivation.
	//
	// The work list is defaulted because the summary reaches here as an unvalidated cast over a
	// JSON artifact (see readFleetSummary), and one that omits the list has no
	// such field. No list means no ancestors, which is already the null-rank case; it must not be
	// a reason to lose the cycle's suggestions.
	const kept =
		cycleFailed || !output
			? []
			: dropFreshCoverageSuggestions(output.suggestions, fleetSummary.projects ?? []);
	const ranked = capSuggestions(stampSuggestionRanks(kept, fleetSummary.prioritizedWork ?? []));
	const status: DirectorCycleRecord['status'] = cycleFailed ? 'failed' : 'completed';
	const totalSuggestions = cycleFailed ? 0 : (output?.suggestions.length ?? 0);
	const resolvedReason = cycleFailed
		? (failureReason ?? defaultFailureReason(exitCode, outputStatus))
		: null;
	// Invariant: suggestion inserts and the terminal cycle update are committed atomically — the
	// persistCycleResult command runs them inside one transaction in the DB worker.
	const outcome = await withSqliteRetry(
		() =>
			deps.commands.persistCycleResult({
				// Committed with the suggestions rather than after them: a restart between the two
				// used to leave a completed cycle nothing would ever consider again.
				autoLaunchDecision: buildAutoLaunchDecision(deps.getConfig()),
				createdAt,
				cycleId,
				cycleUpdate: {
					completedAt: Date.now(),
					failureReason: resolvedReason,
					fleetHealthScore: fleetSummary.fleetAggregations.fleetHealthScore,
					inputCoverage: cycleFailed ? null : inputCoverage,
					status,
					totalSuggestions,
				},
				dedupWindowMs: SUGGESTION_DEDUP_WINDOW_MS,
				suggestions: ranked,
			}),
		{ label: 'director.persistCycleResult' },
	);
	if (outcome.suppressed > 0) {
		webLogger.info(
			{ cycleId, inserted: outcome.inserted, suppressed: outcome.suppressed },
			'Director suggestions suppressed as recently user-dismissed duplicates',
		);
	}
	broadcastCycle(deps.hub, cycleId, status, status, outcome.inserted);
}

// Last-resort explanation when no run summary/error was captured. Distinguishes a
// non-zero backend exit from a structurally bad/absent output artifact so the UI
// still says something more useful than a bare "failed".
function defaultFailureReason(
	exitCode: number,
	outputStatus: DirectorOutputStatus | undefined,
): string {
	if (outputStatus === 'missing') {
		return 'Director produced no output (the backend run ended before writing results).';
	}
	if (outputStatus === 'invalid') {
		return 'Director output was malformed and could not be parsed.';
	}
	return `Director backend run failed (exit code ${exitCode}).`;
}

export function broadcastCycle(
	hub: WebSocketHub,
	cycleId: string,
	status: DirectorCycleRecord['status'],
	stage: DirectorCycleStage,
	totalSuggestions?: number,
	directAiMeta?: DirectAiMeta | null,
): void {
	hub.broadcast({
		payload: {
			cycleId,
			stage,
			status,
			...(directAiMeta ? { directAiMeta } : {}),
			...(totalSuggestions === undefined ? {} : { totalSuggestions }),
		},
		type: 'director_cycle',
	});
}
