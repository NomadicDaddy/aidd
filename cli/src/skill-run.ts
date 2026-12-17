import type { ParsedArgs } from 'aidd-shared/args/index';
import type { ResolvedConfig } from 'aidd-shared/config';
import type { AiddRunDriver } from 'aidd-shared/run-provenance';
import type { SkillRootPaths } from 'aidd-shared/skills/catalog';
import type { SkillDefinition } from 'aidd-shared/skills/definition';

import { compileSkillDirective, readSkillDefinition } from 'aidd-shared/skills/catalog';
import { runsAsAudit, skillHoldRefusal } from 'aidd-shared/skills/skill-reach';
import { dirname } from 'node:path';

import { skillContractDeps, type SkillContractDeps } from './metadata/scaffoldSkillContracts.ts';

/** One audit name, or a comma list of them: upper case, as audit definitions are named. */
const AUDIT_NAME_LIST = /^[A-Z][A-Z0-9_]*(?:,[A-Z][A-Z0-9_]*)*$/;

/**
 * The skill arguments after the app: `--audit-all` or audit names, and nothing else.
 * @param args - The parsed arguments.
 * @param skill - The skill definition, for the error.
 * @returns Every word after the app.
 * @throws Error when a word is neither `--audit-all` nor an audit name.
 */
function auditWords(args: ParsedArgs, skill: SkillDefinition): string[] {
	const words = (args.skillArgs ?? '').trim().split(/\s+/).filter(Boolean);
	// The app is the first word, by position, whatever its case (an app may be called HUB); the run's
	// project already names it.
	const rest = words[0]?.startsWith('--') === true ? words : words.slice(1);
	const unknown = rest.find((word) => word !== '--audit-all' && !AUDIT_NAME_LIST.test(word));
	if (unknown !== undefined) {
		throw new Error(`skill '${skill.id}' got '${unknown}', which is not an audit name`);
	}
	return rest;
}

/** The skill's own `aidd-run-audits` followed by the named ones, split on commas. */
function skillAuditNames(skill: SkillDefinition, named: string[]): string[] {
	const fixed = skill.metadata['aidd-run-audits'];
	return [...(fixed ? [fixed] : []), ...named]
		.flatMap((list) => list.split(','))
		.map((name) => name.trim())
		.filter(Boolean);
}

/**
 * A skill whose whole job is to run aidd's audit mode (`aidd-run: audit` in its metadata) becomes
 * that audit run itself. Run as a skill session, it would start a second aidd run from inside the
 * first (skill-catalog clause 11 and criterion 15; external-cli-backends clause 23). The skill's
 * arguments are
 * `<app> [<audit>[,<audit>...] | --audit-all]`; the run's project already names the app, and
 * `aidd-run-audits` supplies the audit for a single-audit skill such as hygiene.
 * @param args - The parsed arguments, rewritten in place into an audit run.
 * @param skill - The skill definition.
 * @returns The run's provenance: still the skill, which is what the operator launched.
 */
function runSkillAsAudit(args: ParsedArgs, skill: SkillDefinition): PreparedSkillRun {
	const rest = auditWords(args, skill);
	const names = skillAuditNames(
		skill,
		rest.filter((word) => word !== '--audit-all'),
	);
	args.auditMode = true;
	args.auditAll = rest.includes('--audit-all');
	args.auditNames = names;
	if (!args.auditAll && names.length === 0) {
		throw new Error(`skill '${skill.id}' needs audit names or --audit-all`);
	}
	// Not a directive any more: the audit mode's own prompt and contract run instead.
	args.directiveReadonly = false;
	delete args.skillId;
	delete args.skillArgs;
	delete args.skillIntent;
	return {
		contracts: undefined,
		driver: { driverId: skill.id, driverKind: 'skill', driverSha256: skill.definitionSha256 },
	};
}

/** Refuse a held run whose skill would take its work past the held branch, before anything is set up. */
function requireHoldable(args: ParsedArgs, skill: SkillDefinition): void {
	const reason = args.worktreeHold ? skillHoldRefusal(skill) : undefined;
	if (reason === undefined) return;
	throw new Error(`skill '${skill.id}' ${reason}, so a run with --hold can't use it`);
}

export interface PreparedSkillRun {
	contracts: SkillContractDeps | undefined;
	driver: AiddRunDriver;
}

// The roots a skill body may name, as they are on this machine. Only the aidd installation is
// always known; the others come from config and stay undefined when unconfigured, which
// compileSkillDirective reports rather than papering over.
function skillRootPaths(config: ResolvedConfig, rootDir: string): SkillRootPaths {
	// spernakitRoot = parent of the configured init script, the sole spernakit marker.
	const spernakit = config.web.spernakitInitScript;
	return {
		aidd: rootDir,
		...(config.applicationsRoot ? { applications: config.applicationsRoot } : {}),
		...(config.projectDir ? { project: config.projectDir } : {}),
		...(spernakit ? { spernakit: dirname(spernakit) } : {}),
	};
}

/**
 * Compile the invoked skill into the run's custom prompt and report the contract dependencies to
 * stage. Returns undefined when the run is not a skill run, or when the skill declares nothing to
 * stage. Assigns `args.customPrompt` because the skill directive *is* the run's prompt.
 */
export async function prepareSkillRun(
	args: ParsedArgs,
	config: ResolvedConfig,
	rootDir: string,
): Promise<PreparedSkillRun | undefined> {
	if (!args.skillId) return undefined;
	const skill = await readSkillDefinition(rootDir, args.skillId, config.web.dataDir);
	requireHoldable(args, skill);
	if (runsAsAudit(skill)) return runSkillAsAudit(args, skill);
	const directive = compileSkillDirective(
		skill,
		args.skillArgs ?? '',
		skillRootPaths(config, rootDir),
	);
	// A blank compiled directive would launch an agent with no task and no permission
	// wrapper — the same hole validateParsedArgs closes for CLI-supplied prompts.
	if (directive.trim() === '') {
		throw new Error(`skill '${args.skillId}' compiled to an empty directive`);
	}
	args.customPrompt = directive;
	// The invoked skill's declared contract dependencies are staged into the project's `.aidd/` so a
	// sandboxed agent can read them locally instead of reaching for a path outside the project.
	return {
		contracts: skillContractDeps(skill),
		driver: {
			driverId: skill.id,
			driverKind: 'skill',
			driverSha256: skill.definitionSha256,
		},
	};
}
