import type { ProjectFeature, ProjectRoadmapSummary } from '../../../api/types.ts';
import type {
	BacklogFeatureActionsProps,
	InProgressFeatureActionsProps,
	InvalidStatusFeatureActionsProps,
	WaitingApprovalFeatureActionsProps,
} from './FeatureActionVariants.tsx';

import { Badge } from '../../../components/ui/badge.tsx';
import { cn } from '../../../lib/cn.ts';
import { controlFocusClass, quietSelectClass, selectClass } from '../../../lib/formStyles.ts';
import { toneBadge } from '../../../lib/tones.ts';
import {
	BacklogFeatureActions,
	DeferredFeatureActions,
	InProgressFeatureActions,
	InvalidStatusFeatureActions,
	ReadOnlyFeatureActions,
	WaitingApprovalFeatureActions,
} from './FeatureActionVariants.tsx';
import {
	FEATURE_STATUS_OPTIONS,
	featurePriorityTone,
	featureSourceLabel,
	sourceLabelCategory,
} from './featuresUtils.ts';
import { featureSourceCategoryLabel, featureSourceDisplayLabel, stringValue } from './shared.ts';

const FEATURE_PRIORITY_OPTIONS = [1, 2, 3, 4, 5];

/**
 * Priority, edited the one way. Both the table and the stacked card call this selector. The value
 * is the feature's own: it orders work inside the milestone and does not move the feature between
 * milestones, which is what the Milestone selector is for. A priority shared by every visible row
 * stays neutral; otherwise the tone carries the distinction (P1 red, P2 amber, P3 neutral).
 */
export function FeaturePriorityControl({
	deemphasized,
	disabled,
	feature,
	onChange,
	priority,
}: {
	deemphasized: boolean;
	disabled: boolean;
	feature: ProjectFeature;
	onChange: (priority: number) => void;
	priority: number | string | undefined;
}) {
	if (typeof priority !== 'number') {
		return <span className="text-xs text-muted-foreground">—</span>;
	}
	const id = feature.id || stringValue(feature, 'id');
	// A record can carry a value outside the offered range; it stays selectable so opening the
	// control never changes it.
	const options = FEATURE_PRIORITY_OPTIONS.includes(priority)
		? FEATURE_PRIORITY_OPTIONS
		: [...FEATURE_PRIORITY_OPTIONS, priority].sort((a, b) => a - b);
	const tone = deemphasized ? 'neutral' : featurePriorityTone(priority);
	return (
		<select
			aria-label={`Priority for ${id}`}
			className={cn(
				// No fixed width: the select sizes to its widest option and yields to the track
				// through max-w-full, the same contract the Milestone and Source selectors beside
				// it already carry.
				'min-h-11 max-w-full cursor-pointer rounded-md border-0 px-2 py-1 text-xs font-medium whitespace-nowrap ring-1 outline-none ring-inset sm:min-h-0',
				controlFocusClass,
				toneBadge[tone],
			)}
			disabled={disabled}
			onChange={(event) => onChange(Number(event.target.value))}
			title={`Priority P${priority}; orders this feature within its milestone`}
			value={priority}>
			{options.map((option) => (
				<option key={option} value={option}>
					P{option}
				</option>
			))}
		</select>
	);
}

export function FeatureSourceControl({
	disabled,
	feature,
	inventory,
	onChange,
	quiet = false,
}: {
	disabled: boolean;
	feature: ProjectFeature;
	inventory: ProjectFeature[];
	onChange: (category: string) => void;
	quiet?: boolean;
}) {
	const id = feature.id || stringValue(feature, 'id');
	const label = featureSourceLabel(feature);
	const sourceCategory = sourceLabelCategory(label);
	if (sourceCategory !== 'feature') {
		return (
			<div className="space-y-0.5">
				<div className="text-foreground">{featureSourceDisplayLabel(label)}</div>
				<div className="text-[0.6875rem] text-muted-foreground">
					{sourceCategory === 'audit' ? 'Audit provenance' : 'Remediation identity'}
				</div>
			</div>
		);
	}
	const category = stringValue(feature, 'category');
	const categories = [
		...new Set(
			inventory
				.filter(
					(candidate) => sourceLabelCategory(featureSourceLabel(candidate)) === 'feature',
				)
				.map((candidate) => stringValue(candidate, 'category'))
				.filter(Boolean),
		),
	].sort((left, right) => left.localeCompare(right));
	return (
		<select
			aria-label={`Source for ${id}`}
			className={
				quiet ? `${quietSelectClass} max-w-full px-2` : `${selectClass} max-w-full px-2`
			}
			disabled={disabled}
			onChange={(event) => onChange(event.target.value)}
			title="Source is stored as feature.category"
			value={category}>
			{/*
			 * P1-1: the options carry the category alone, not `Feature: <category>`.
			 *
			 * This control only renders when the row IS a feature, and every option is built from
			 * feature-sourced candidates, so the prefix was constant across the whole select - it
			 * repeated the column header once per row and spent the track saying so. A native
			 * select cannot wrap, and the header's own note sized this 8rem track on the
			 * assumption that it would ("wraps by design"), so the prefix pushed the part that
			 * varies out of view: every feature row read a bare "Feature", while the audit rows
			 * beside them - which render as a wrapping div rather than a select - read
			 * "Audit: HYGIENE" and told you something.
			 *
			 * The width was never the problem. "Devops" fits where "Feature: Devops" did not.
			 *
			 * LOC-6 later measured the residual that commit named: with the prefix gone, the track
			 * was still sized for the wrapping audit rows rather than the select. "Security" plus
			 * its arrow needs 97px against the 96px an 8rem track leaves, and the widest option
			 * "No category" needs 125px - so this control's max-w-full clamp truncated the value
			 * the column exists to carry. The track is 10rem now; this control is unchanged.
			 */}
			<option value="">No category</option>
			{categories.map((option) => (
				<option key={option} value={option}>
					{featureSourceCategoryLabel(option)}
				</option>
			))}
		</select>
	);
}

export function FeatureMilestoneControl({
	disabled,
	feature,
	milestoneOptions,
	onChange,
	quiet = false,
	roadmap,
}: {
	disabled: boolean;
	feature: ProjectFeature;
	milestoneOptions: string[];
	onChange: (milestone: string) => void;
	quiet?: boolean;
	roadmap: null | ProjectRoadmapSummary;
}) {
	const id = feature.id || stringValue(feature, 'id');
	const milestone = typeof feature.milestone === 'string' ? feature.milestone : '';
	const milestoneIsKnown = milestone === '' || milestoneOptions.includes(milestone);
	if (!roadmap) {
		return <span className="text-xs text-muted-foreground">—</span>;
	}
	return (
		<div className="flex flex-wrap items-center gap-2">
			<select
				aria-label={`Milestone for ${id}`}
				className={
					quiet
						? `${quietSelectClass} max-w-full px-2`
						: `${selectClass} w-full max-w-44 min-w-0 px-2`
				}
				disabled={disabled || milestoneOptions.length === 0}
				onChange={(event) => onChange(event.target.value)}
				value={milestone}>
				{milestone ? null : (
					<option disabled value="">
						Unassigned
					</option>
				)}
				{milestone && !milestoneIsKnown ? (
					<option disabled value={milestone}>
						Invalid: {milestone}
					</option>
				) : null}
				{milestoneOptions.map((option) => (
					<option key={option} value={option}>
						{option}
					</option>
				))}
			</select>
			{milestone ? null : <Badge tone="amber">Unassigned</Badge>}
			{milestone && !milestoneIsKnown ? <Badge tone="red">Invalid</Badge> : null}
		</div>
	);
}

interface FeatureActionsProps extends BacklogFeatureActionsProps {
	decision: string;
	onApprove: (feature: ProjectFeature, decisionRequired: boolean) => void;
	onDecisionChange: (value: string) => void;
	showStatusControl?: boolean;
	status: string;
}

export function FeatureActions({
	decision,
	disabled,
	feature,
	inventory,
	launching,
	onApprove,
	onDecisionChange,
	onDelete,
	onLaunchRun,
	onSelect,
	onStatusChange,
	runActive,
	showStatusControl = true,
	status,
}: FeatureActionsProps) {
	const inProgressProps: InProgressFeatureActionsProps = {
		disabled,
		feature,
		inventory,
		launching,
		onLaunchRun,
		onSelect,
		runActive,
	};
	if (status === 'backlog') {
		return (
			<BacklogFeatureActions
				{...inProgressProps}
				onDelete={onDelete}
				onStatusChange={onStatusChange}
				showStatusControl={showStatusControl}
			/>
		);
	}
	const statusOnlyProps: InvalidStatusFeatureActionsProps = {
		disabled,
		feature,
		onSelect,
		onStatusChange,
		showStatusControl,
		status,
	};
	if (status === 'deferred') return <DeferredFeatureActions {...statusOnlyProps} />;
	if (
		typeof feature.status === 'string' &&
		!FEATURE_STATUS_OPTIONS.some((option) => option === feature.status)
	) {
		return <InvalidStatusFeatureActions {...statusOnlyProps} />;
	}
	if (status === 'in_progress') return <InProgressFeatureActions {...inProgressProps} />;
	// A record held for review moves on only through aidd land and aidd records change; the backend
	// refuses approval and inline status changes for it, so it offers none.
	const held = feature.blockingContext?.kind === 'held-for-review';
	// Any other blocked record waits on a person's decision, and returning it to backlog is one.
	if (status === 'blocked' && !held) return <DeferredFeatureActions {...statusOnlyProps} />;
	if (status === 'waiting_approval' && !held) {
		const waitingApprovalProps: WaitingApprovalFeatureActionsProps = {
			decision,
			disabled,
			feature,
			onApprove,
			onDecisionChange,
			onDelete,
			onSelect,
			onStatusChange,
		};
		return <WaitingApprovalFeatureActions {...waitingApprovalProps} />;
	}
	return <ReadOnlyFeatureActions feature={feature} onSelect={onSelect} />;
}
