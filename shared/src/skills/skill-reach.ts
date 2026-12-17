// What running a skill really does, read from its own metadata, where a caller has to know before it
// starts one.

import type { SkillDefinition } from './definition.ts';

type Declared = Pick<SkillDefinition, 'metadata'>;

/** Whether the skill becomes an audit run rather than a skill session (`aidd-run: audit`). */
export function runsAsAudit(skill: Declared): boolean {
	return skill.metadata['aidd-run'] === 'audit';
}

/**
 * What the skill changes outside the project it runs in, in words that follow its step's name, such
 * as "publishes the work" (`aidd-outside-project`). Undefined when it declares nothing.
 * @param skill The skill.
 * @returns The words, or undefined.
 */
export function changesOutsideProject(skill: Declared): string | undefined {
	return skill.metadata['aidd-outside-project'];
}
