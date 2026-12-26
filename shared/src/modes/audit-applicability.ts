import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	type AuditApplicabilityRule,
	auditApplicabilityRules,
} from '../metadata/audit-freshness/not-applicable.ts';
import { resolveRootDir } from '../runtime/rootDir.ts';

const frontmatterPattern = /^---\r?\n([^]*?)\r?\n---/;
const applicabilityPattern = /^applicability:\s*['"]?([a-z]+)['"]?\s*$/m;

/**
 * The applicability rule an audit's shipped definition declares. It is read from aidd's own
 * catalog and never from the audited project, so a project cannot make an audit optional.
 * @param auditName The audit, by catalog name.
 * @param rootDir aidd's install root, found from this module's own location by default.
 * @returns The rule, or undefined for an audit that always applies or has no definition.
 */
export async function auditApplicabilityRule(
	auditName: string,
	rootDir: string = resolveRootDir(import.meta.url, 3),
): Promise<AuditApplicabilityRule | undefined> {
	if (!/^[A-Z0-9_]+$/.test(auditName)) return undefined;
	const definition = await readFile(join(rootDir, 'audits', `${auditName}.md`), 'utf8').catch(
		() => '',
	);
	const frontmatter = frontmatterPattern.exec(definition)?.[1] ?? '';
	const declared = applicabilityPattern.exec(frontmatter)?.[1];
	return auditApplicabilityRules.find((rule) => rule === declared);
}

/**
 * The conditional audits among the given ones, each with its rule.
 * @param auditNames The audits to look up.
 * @returns The rules by audit name; an audit that always applies is not in the map.
 */
export async function conditionalAudits(
	auditNames: readonly string[],
): Promise<Map<string, AuditApplicabilityRule>> {
	const rules = new Map<string, AuditApplicabilityRule>();
	for (const auditName of auditNames) {
		const rule = await auditApplicabilityRule(auditName);
		if (rule !== undefined) rules.set(auditName, rule);
	}
	return rules;
}
