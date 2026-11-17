import { snapshotStepInputs } from '../../smoke-cache.ts';
import {
	collectDependencies,
	createSmokeCacheEvaluationContext,
	hashDependencies,
} from '../smoke-cache/collect.ts';
import { isCacheableStep } from '../smoke-cache/dependencies.ts';

/**
 * Steps that write the frontend/dist they also declare as an input. build:analyze rebuilds the
 * bundle under its analysis overlay and then checks the report against those bytes, so dist is in
 * its cache key (dependencies.ts), but the build itself rewrites dist/release-build.json and the
 * aidd-build-timestamp meta in dist/index.html on every run. A before/after comparison over dist
 * therefore always differed, and every full gate failed the step as "inputs changed".
 */
const DIST_WRITING_STEPS = new Set(['build:analyze']);

/**
 * What runGuardedStep compares before and after a step: its declared inputs, less the frontend/dist
 * a dist-writing step produces itself. Every other input, sources included, is still compared, so
 * an edit made while such a step runs still fails it. The key it publishes is unchanged: taken
 * after the run, with dist as the step wrote it, so a later change to dist still misses the cache.
 */
export async function snapshotGuardInputs(root: string, step: string): Promise<null | string> {
	if (!DIST_WRITING_STEPS.has(step)) return await snapshotStepInputs(root, step);
	if (!isCacheableStep(step)) return null;
	const context = createSmokeCacheEvaluationContext();
	const dependencies = await collectDependencies(root, step, context);
	return await hashDependencies(root, dependencies, false, context);
}
