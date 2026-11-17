import type { BackendName, RunPlan } from 'aidd-shared/plan/types';

import { restNativeAfterZaiWeeklyLimit } from 'aidd-shared/provider-rest/store';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';

import { weeklyLimitExhausted } from '../../backends/rate-limit.ts';

/**
 * How long a run keeps retrying zai's exhausted weekly limit before it ends, and how long native
 * then rests (Phillip's choice A, #39957 on #39950). At the five-minute fallback backoff the hour is
 * about twelve retries, which keeps the early recoveries 3671df64 measured (two of six weekly
 * resets came back within the hour) without looping silently to the run's deadline.
 */
export const WEEKLY_LIMIT_RETRY_WINDOW_MS = 60 * 60 * 1000;
export const WEEKLY_LIMIT_REST_MS = 60 * 60 * 1000;

/**
 * Called for every rate-limited iteration. It keeps the start of the current unbroken run of zai
 * weekly-limit iterations on the accumulator, and any other rate limit clears it; the caller clears
 * it on every iteration that was not rate-limited. Once that run has lasted the window, it returns
 * the summary the run ends with, after resting native if the limited run was native on zhipu. That
 * rest withholds every native launch for its hour, whatever provider it would use. Otherwise it
 * returns undefined and the run sleeps its fallback backoff as before.
 */
export async function weeklyLimitEnding(
	deps: OrchestratorDeps,
	plan: RunPlan,
	acc: RunAccumulator,
	message: string | undefined,
	limitedBackend: BackendName | undefined,
	now: number = Date.now(),
): Promise<string | undefined> {
	const limit = weeklyLimitExhausted(message);
	if (limit === undefined) {
		delete acc.weeklyLimitSinceMs;
		return undefined;
	}
	acc.weeklyLimitSinceMs ??= now;
	const elapsedMs = now - acc.weeklyLimitSinceMs;
	if (elapsedMs < WEEKLY_LIMIT_RETRY_WINDOW_MS) return undefined;
	const reset =
		limit.statedReset === undefined
			? 'no stated reset'
			: `stated reset ${limit.statedReset} (read as UTC+8)`;
	const rest = await restAfterWeeklyLimit(deps, plan, limitedBackend, now);
	return `zai weekly limit exhausted (HTTP 429, code 1310): ${String(Math.round(elapsedMs / 60_000))} min of retries failed; ${reset}; ${rest}`;
}

async function restAfterWeeklyLimit(
	deps: OrchestratorDeps,
	plan: RunPlan,
	limitedBackend: BackendName | undefined,
	now: number,
): Promise<string> {
	// A triumvirate stage result does not say which role's backend was limited (run-gates).
	if (limitedBackend === undefined) return 'no rest: this run does not name the limited backend';
	if (limitedBackend !== 'native' || plan.provider !== 'zhipu') {
		return `no rest: the run used ${limitedBackend} on ${plan.provider ?? 'an unknown provider'}, not native on zhipu`;
	}
	if (deps.dataDir === undefined) return 'no rest: no data directory';
	return await writeNativeRest(deps.dataDir, now);
}

/** Writes native's rest under `dataDir` and says what happened, never throwing. */
async function writeNativeRest(dataDir: string, now: number): Promise<string> {
	try {
		const rest = await restNativeAfterZaiWeeklyLimit(
			dataDir,
			new Date(now + WEEKLY_LIMIT_REST_MS),
			new Date(now),
		);
		return rest === undefined ? 'no rest written' : `native rests until ${rest.until}`;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return `no rest: could not write it (${message})`;
	}
}
