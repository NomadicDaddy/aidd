import { reportOpensWithMarker } from './metadata.ts';

/**
 * What a conditional audit's applicability rule depends on, as its definition declares it in the
 * `applicability` frontmatter field. An audit without the field always applies.
 *
 * - `codebase`: the audit applies when the project's code has the surface it examines, so a
 *   not-applicable answer is reconsidered once the code has changed enough or the answer is old.
 * - `proposal`: the audit applies to a pending decision the launch names. No code change creates
 *   one, so the answer stands until a launch asks for the audit by name.
 */
export const auditApplicabilityRules = ['codebase', 'proposal'] as const;

export type AuditApplicabilityRule = (typeof auditApplicabilityRules)[number];

/**
 * The leading line of a report recording that a conditional audit does not apply to the project.
 * It carries the rule, so a freshness reader knows from the report alone what the answer hangs on.
 * @param rule The applicability rule the audit's definition declares.
 * @returns The marker line.
 */
export function notApplicableMarker(rule: AuditApplicabilityRule): string {
	return `<!-- aidd:audit-not-applicable ${rule} -->`;
}

/**
 * The applicability rule behind a report that records "not applicable".
 * @param content The report file's content.
 * @returns The rule, or undefined when the report records something else.
 */
export function notApplicableRuleOf(content: string): AuditApplicabilityRule | undefined {
	return auditApplicabilityRules.find((rule) =>
		reportOpensWithMarker(content, [notApplicableMarker(rule)]),
	);
}
