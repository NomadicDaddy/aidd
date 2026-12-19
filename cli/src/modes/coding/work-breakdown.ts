import {
	dependenciesAreSatisfied,
	type Feature,
	isAuditFinding,
	isFeatureOutstanding,
	isFeatureParked,
} from 'aidd-shared/metadata/features';

export interface FeatureWorkBreakdown {
	dependencyBlocked: number;
	eligible: number;
	incoherentPassing: string[];
	/** Waiting on approval, a named condition or acceptance: no run selects these. */
	parked: number;
	remaining: number;
}

export function featureWorkBreakdown(
	features: Feature[],
	allFeatures: Feature[],
	includeAudit: boolean,
): FeatureWorkBreakdown {
	// Deferred records are not remaining work: they are neither eligible nor waiting on anyone.
	const remainingFeatures = features.filter(
		(feature) => isFeatureOutstanding(feature) && feature.status !== 'completed',
	);
	const incoherentPassing = features
		.filter((feature) => feature.passes === true && feature.status !== 'completed')
		.map((feature) => feature.directory ?? feature.id)
		.sort();
	const parked = remainingFeatures.filter(isFeatureParked);
	const otherwiseEligible = remainingFeatures
		.filter((feature) => !isFeatureParked(feature))
		.filter((feature) => includeAudit || !isAuditFinding(feature));
	const dependencyBlocked = otherwiseEligible.filter(
		(feature) => !dependenciesAreSatisfied(feature, allFeatures),
	);
	return {
		dependencyBlocked: dependencyBlocked.length,
		eligible: otherwiseEligible.length - dependencyBlocked.length,
		incoherentPassing,
		parked: parked.length,
		remaining: remainingFeatures.length,
	};
}

function incoherentPassingDescription(featureIds: string[]): string {
	return `Feature metadata is incoherent and cannot be selected: ${featureIds.join(', ')} (passes=true with a non-completed status)`;
}

export function noWorkDescription(breakdown: FeatureWorkBreakdown): string {
	if (breakdown.incoherentPassing.length > 0)
		return incoherentPassingDescription(breakdown.incoherentPassing);
	if (breakdown.parked > 0 && breakdown.eligible === 0 && breakdown.dependencyBlocked === 0) {
		return `No selectable incomplete coding features are available; ${breakdown.parked} feature(s) are parked (waiting on approval, a named condition or acceptance)`;
	}
	if (breakdown.dependencyBlocked > 0) {
		const pendingSuffix =
			breakdown.parked > 0
				? `; ${breakdown.parked} feature(s) are parked (waiting on approval, a named condition or acceptance)`
				: '';
		return `No eligible incomplete coding features are available; ${breakdown.dependencyBlocked} feature(s) are dependency-blocked${pendingSuffix}`;
	}
	return 'No incomplete coding features are available';
}

export function noWorkSummary(breakdown: FeatureWorkBreakdown): string {
	if (breakdown.incoherentPassing.length > 0)
		return incoherentPassingDescription(breakdown.incoherentPassing);
	if (breakdown.remaining === 0) return 'coding has no incomplete feature work';
	if (breakdown.parked > 0 && breakdown.eligible === 0 && breakdown.dependencyBlocked === 0) {
		return `coding has no selectable incomplete feature work; ${breakdown.parked} feature(s) parked (waiting on approval, a named condition or acceptance)`;
	}
	if (breakdown.dependencyBlocked > 0) {
		const pendingSuffix =
			breakdown.parked > 0
				? `; ${breakdown.parked} feature(s) parked (waiting on approval, a named condition or acceptance)`
				: '';
		return `coding has no eligible incomplete feature work; ${breakdown.dependencyBlocked} feature(s) dependency-blocked${pendingSuffix}`;
	}
	return 'coding has no incomplete feature work';
}
