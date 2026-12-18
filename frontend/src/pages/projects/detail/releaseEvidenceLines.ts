import type { ReleaseEvidence, ReleaseTag } from '../../../api/types.ts';

// The Release evidence stage completes on local tag presence. These lines say what the tags point
// at, and nothing more: no line claims a revision shipped, was distributed or is deployed.

const UNAVAILABLE_REASON: Record<
	Extract<ReleaseEvidence, { status: 'unavailable' }>['reason'],
	string
> = {
	'git-failed': 'git failed',
	'no-head': 'the current branch has no commits yet',
	'not-a-repository': 'the project folder is not its own git repository',
	'timed-out': 'git did not answer in time',
};

export const RELEASE_EVIDENCE_SCOPE =
	'Read from local tags only. GitHub, package registries and running servers are not checked.';

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function positionText(tag: ReleaseTag): string {
	const commits = plural(tag.distance ?? 0, 'commit');
	switch (tag.position) {
		case 'after':
			return `${commits} after HEAD`;
		case 'at-head':
			return 'at HEAD';
		case 'before':
			return `${commits} before HEAD`;
		case 'diverged':
			return 'on a different line of history from HEAD';
		case 'unknown':
			return 'its place against HEAD is not known (shallow or incomplete history)';
	}
}

function tagText(tag: ReleaseTag): string {
	const dateLabel = tag.kind === 'annotated' ? 'tagged' : 'commit dated';
	return `${tag.tag} (${tag.commit.slice(0, 7)}, ${dateLabel} ${tag.date.slice(0, 10)}): ${positionText(tag)}`;
}

/**
 * The detail lines for the Release evidence stage.
 * @param evidence - What the detail endpoint read from the local tags.
 * @param deploymentExpected - False for a local-deployment profile, which expects no deployment.
 * @returns One line per fact, in display order.
 */
export function releaseEvidenceLines(
	evidence: ReleaseEvidence,
	deploymentExpected: boolean,
): string[] {
	if (evidence.status === 'unavailable') {
		return [`Couldn't read local tags: ${UNAVAILABLE_REASON[evidence.reason]}.`];
	}
	const version = evidence.version
		? `Local version tag ${tagText(evidence.version)}.`
		: 'No local version tag (vX.Y.Z).';
	let deployment: string;
	if (evidence.deployment) {
		deployment = `Local deployment tag ${tagText(evidence.deployment)}. The deploy recipe writes this marker; it does not show what is running.`;
	} else if (deploymentExpected) {
		deployment = 'No local deployment tag (deploy-YYYYMMDD-HHMMSS).';
	} else {
		deployment = 'No deployment expected.';
	}
	return [version, deployment];
}
