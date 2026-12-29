import type { PromptPlan } from 'aidd-shared/plan/types';

import { commitsNothing, noCommitGitPolicy } from './no-commit.ts';
import { readFragment } from './shared.ts';

const gitPolicyFragment = 'prompts/_common/artifact-git-policy.md';

const guardrailFragments = [
	'prompts/_common/hard-constraints.md',
	'prompts/_common/forbidden-commands.md',
	gitPolicyFragment,
	'prompts/_common/skill-selection.md',
] as const;

// The shared hard-constraints blocked-state flow (document the question in
// /.aidd/CHANGELOG.md, park the feature as waiting_approval) is written for mutating
// feature work. Audit mode is read-only and has no selected feature, so following that
// flow would both violate the audit prompt's own write prohibition and reference a
// feature that does not exist. Rendered after the shared fragments so it wins.
const auditModeAdjustment = `### AUDIT MODE ADJUSTMENT (overrides the blocked-state flow above)

This is a read-only audit session with no selected feature. Where the constraints above say to document a blocker in \`/.aidd/CHANGELOG.md\` or set a feature to \`"status": "waiting_approval"\`, or a text below says to mark one \`blocked\`, do none of it — audit mode never writes \`/.aidd/\` files or git. If the audit is genuinely blocked, for example because a check it requires must test an app address that does not respond, end with the could-not-run \`AIDD_RESULT\` the result contract below describes (\`"auditStatus":"unavailable"\` with an \`unavailableReason\` naming the check and why). aidd records the reason, does not retry the audit in this run, goes on to the next audit and leaves this one stale. Never end a blocked audit without \`AIDD_RESULT\`: aidd reads that as an audit that produced nothing, and retries it.`;

async function readGuardrail(plan: PromptPlan, rootDir: string, path: string): Promise<string> {
	if (path === gitPolicyFragment && commitsNothing(plan)) return noCommitGitPolicy;
	return readFragment(rootDir, path);
}

export async function applyGuardrails(
	plan: PromptPlan,
	rootDir: string,
	source: string,
): Promise<string> {
	const parts: string[] = [];
	for (const path of guardrailFragments) {
		const fragment = await readGuardrail(plan, rootDir, path);
		if (fragment.trim()) parts.push(fragment.trim());
	}
	if (plan.mode === 'audit' && parts.length > 0) parts.push(auditModeAdjustment);
	if (parts.length === 0) return source;
	return `${parts.join('\n\n---\n\n')}\n\n---\n\n${source}`;
}
