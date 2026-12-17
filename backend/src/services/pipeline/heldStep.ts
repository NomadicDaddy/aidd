import { canHold } from 'aidd-shared/runs/isolation';
import { skillHoldRefusal } from 'aidd-shared/skills/skill-reach';

import type { RecipeConfigValue, RecipeStepDefinition, WebRunMode } from '../../types.ts';
import type { RecipeService } from '../recipeService.ts';

import { webLogger } from '../../logger.ts';
import { configString, requestFromAiddCliStep } from './helpers.ts';

// What a session that holds its work can run. The launch asks about every step before anything runs,
// and the step runner asks again about each step as it starts, since a recipe can be edited in between.

/** Where a step's recipe and skill are looked up. */
export type HoldCatalog = Pick<RecipeService, 'findRecipeByName' | 'findSkill'>;

type StepConfig = Record<string, RecipeConfigValue>;

const MODE_NAMES: Partial<Record<WebRunMode, string>> = {
	audit: 'an audit',
	interview: 'an interview',
	triumvirate: 'a Triumvirate run',
};

/**
 * Why a run of this mode can't hold its work.
 * @param mode The mode.
 * @returns Words that follow the run's or step's name, or undefined when it can hold.
 */
export function modeRefusal(mode: WebRunMode): string | undefined {
	return canHold(mode) ? undefined : `is ${MODE_NAMES[mode] ?? `a ${mode} run`}`;
}

async function skillRefusal(
	config: StepConfig,
	catalog: Pick<HoldCatalog, 'findSkill'>,
): Promise<string | undefined> {
	const id = configString(config, 'skillId');
	if (id === undefined) return undefined;
	try {
		const skill = await catalog.findSkill(id);
		// A missing skill fails when its step runs, as it does without a hold.
		return skill && skillHoldRefusal(skill);
	} catch (err) {
		// What it would change is unknown, and one bad skill must not hide every other recipe.
		webLogger.warn({ err, skillId: id }, 'skillRefusal: the skill could not be read');
		return "uses a skill that couldn't be read";
	}
}

/**
 * Why a held session can't run a step: the step works in the live checkout, or reaches past the
 * project, so its changes would get out before anyone reviewed them.
 * @param step The step.
 * @param config Its config as it would run, with parameters filled in.
 * @param catalog Where its skill is looked up.
 * @returns Words that follow the step's name, or undefined when it can run.
 */
export async function stepRefusal(
	step: RecipeStepDefinition,
	config: StepConfig,
	catalog: Pick<HoldCatalog, 'findSkill'>,
): Promise<string | undefined> {
	if (step.preHookJson !== undefined || step.postHookJson !== undefined)
		return 'has a hook, which runs in the live checkout';
	if (step.stepType === 'shell') return 'is a shell step, which runs in the live checkout';
	if (step.stepType === 'skill') return skillRefusal(config, catalog);
	if (step.stepType !== 'aidd-cli') return undefined;
	const request = requestFromAiddCliStep({ config, pipelineSessionId: '', projectDir: '' });
	return modeRefusal(request.mode ?? 'coding');
}

/**
 * Why a step may not start in this session. The launch already refused what it could see, so this
 * catches a recipe edited since, in a nested recipe or across a web restart.
 * @param hold Whether the session holds its work.
 * @param step The step about to start.
 * @param config Its config with parameters filled in.
 * @param catalog Where its skill is looked up.
 * @returns The step's error, or undefined when it may start.
 */
export async function holdMismatch(
	hold: boolean,
	step: RecipeStepDefinition,
	config: StepConfig,
	catalog: Pick<HoldCatalog, 'findSkill'>,
): Promise<string | undefined> {
	if (!hold)
		return step.hold === true
			? `Step “${step.name}” must hold its work for review, but this session doesn't hold. Nothing of it ran.`
			: undefined;
	const reason = await stepRefusal(step, config, catalog);
	return reason === undefined
		? undefined
		: `Step “${step.name}” ${reason}, so it can't run in a session that holds its work. Nothing of it ran.`;
}
