import type { MaturityInvocation } from './maturity.ts';

export const MATURITY_INVOCATIONS: Readonly<Record<string, MaturityInvocation>> = {
	'assertions.md': {
		args: '{app}/.aidd/assertions.md',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'review-or-create-doc',
	},
	audits: { kind: 'audit' },
	'changelog.entries': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'document-changes',
	},
	'CONTEXT.md': {
		hint: 'Follow the Context maintenance procedure in docs/reference/external-skills.md; unresolved domain decisions require owner input, not an invented interview result.',
		kind: 'manual',
		target: 'CONTEXT.md',
	},
	'deploy-config': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'deployment-readiness',
	},
	'deployment.md': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'deployment-readiness',
	},
	'docs/': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'document-changes',
	},
	'feature.json': { kind: 'feature' },
	'project-profile.json': { kind: 'profile' },
	'project-structure.md': {
		args: '{app}/.aidd/project-structure.md',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'review-or-create-doc',
	},
	'project.md': {
		hint: 'Edit .aidd/project.md directly — this file is maintained by hand.',
		kind: 'manual',
		target: '.aidd/project.md',
	},
	'questions.md': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'onboarding-interview',
	},
	'release.tag': {
		hint: 'Tag a release locally (e.g. `git tag v1.0.0`), or run the deploy recipe, which writes a deploy-* tag on success.',
		kind: 'manual',
		target: 'git tag',
	},
	'roadmap.json': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		postScript: 'bun run aidd-tools -- roadmap:apply --project-dir {app}',
		skillId: 'update-roadmap',
	},
	'screen-map.md': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'update-screen-map',
	},
	'spec.md': {
		args: '{app}/.aidd/spec.md',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'review-or-create-doc',
	},
	'testing-scenarios.md': {
		args: '{app}',
		executionIntent: 'apply-changes',
		kind: 'skill',
		skillId: 'testing-scenarios',
	},
};
