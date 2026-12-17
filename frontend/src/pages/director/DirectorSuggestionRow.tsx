import { default as ExternalLink } from 'lucide-react/dist/esm/icons/external-link';
import { default as Eye } from 'lucide-react/dist/esm/icons/eye';
import { default as Play } from 'lucide-react/dist/esm/icons/play';
import { default as Trash2 } from 'lucide-react/dist/esm/icons/trash-2';
import { useId, useState } from 'react';
import { Link } from 'react-router';

import type { DirectorSuggestionRecord } from '../../api/types.ts';
import type { Tone } from '../../lib/tones.ts';

import { DisclosureMarker } from '../../components/shared/DisclosureMarker.tsx';
import { HoldForReviewField } from '../../components/shared/HoldForReviewField.tsx';
import { Badge } from '../../components/ui/badge.tsx';
import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { riskLabel, riskTone } from '../../lib/directorConstants.ts';
import { humanizeEnum } from '../../lib/formatters.ts';
import { microLabelClass, proseMeasureClass } from '../../lib/typography.ts';
import { DirectorSuggestionEvidence } from './DirectorSuggestionEvidence.tsx';

function TaskReading({ taskType }: { taskType: DirectorSuggestionRecord['taskType'] }) {
	return <span className="text-xs text-muted-foreground">{humanizeEnum(taskType)}</span>;
}

function statusTone(status: DirectorSuggestionRecord['status']): Tone {
	if (status === 'launched') return 'emerald';
	if (status === 'launching') return 'teal';
	return 'neutral';
}

function NarrativeSection({ children, title }: { children: string; title: string }) {
	return (
		<section>
			<h4 className={`${microLabelClass} text-muted-foreground`}>{title}</h4>
			<p className={`mt-1 text-sm break-words text-foreground ${proseMeasureClass}`}>
				{children}
			</p>
		</section>
	);
}

/**
 * A targeted suggestion's title ends with the feature id it targets, in brackets
 * (backend priority/targetedWork.ts). That id is split off only when it is the one the suggestion
 * would launch with (suggestedArgs `feature` or `filterValue`), so a title that merely ends in
 * brackets stays whole.
 */
function splitTargetId(suggestion: DirectorSuggestionRecord): {
	heading: string;
	id: null | string;
} {
	const whole = { heading: suggestion.title, id: null };
	const match = /^(.+) \(([a-z0-9][a-z0-9-]*)\)$/s.exec(suggestion.title);
	if (!match?.[1] || !match[2]) return whole;
	return launchTargetOf(suggestion.suggestedArgs) === match[2]
		? { heading: match[1], id: match[2] }
		: whole;
}

/** The feature id a suggestion launches against, from its JSON `suggestedArgs`, if any. */
function launchTargetOf(suggestedArgs: null | string): unknown {
	if (!suggestedArgs) return undefined;
	try {
		const args: unknown = JSON.parse(suggestedArgs);
		if (args === null || typeof args !== 'object') return undefined;
		const record = args as Record<string, unknown>;
		return record.feature ?? record.filterValue;
	} catch {
		return undefined;
	}
}

export function DirectorSuggestionRow({
	expanded,
	onDismiss,
	onLaunch,
	onPreview,
	onToggle,
	suggestion,
}: {
	expanded: boolean;
	onDismiss: (id: string) => void;
	onLaunch: (launch: { hold: boolean; id: string }) => void;
	onPreview: (suggestion: DirectorSuggestionRecord) => void;
	onToggle: () => void;
	suggestion: DirectorSuggestionRecord;
}) {
	const detailsId = useId();
	const [hold, setHold] = useState(false);
	const { heading, id: targetId } = splitTargetId(suggestion);
	const isFleetWide = suggestion.projectId === null;
	const launchable = suggestion.status === 'pending' && !isFleetWide;
	const launchHref = suggestion.launchedPipelineSessionId
		? `/pipeline-sessions/${encodeURIComponent(suggestion.launchedPipelineSessionId)}`
		: suggestion.launchedRunId
			? `/runs?run=${encodeURIComponent(suggestion.launchedRunId)}`
			: null;

	return (
		<div className="rounded-md bg-muted p-3">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0 flex-[1_1_20rem]">
					{/* Changed by decision: remediation-20261105-director-design-sweep-p2. The
					    sentence gets two lines before it clips, and the target feature id moves to
					    the meta row in the mono face; truncating one string cut both at every
					    viewport, so the id was never fully visible. */}
					<h3
						className="line-clamp-2 text-sm font-semibold break-words text-foreground"
						title={suggestion.title}>
						{heading}
					</h3>
					<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
						{/* The order the Director chose, not the row's position on screen — filters
						    and dismissals move rows around, and an operator comparing two of them
						    should not have to count. A suggestion with no rank shows nothing
						    rather than a zero that would read as "ranked last". */}
						{suggestion.rank === null ? null : (
							<Badge
								casing="preserve"
								title="Rank within the cycle that produced this suggestion">
								#{suggestion.rank}
							</Badge>
						)}
						{targetId === null ? null : (
							// An id has no spaces and can outrun a phone-width row, so the badge is
							// capped at the row and the exact id wraps anywhere (Roger on f57305c4).
							<Badge
								casing="preserve"
								className="max-w-full min-w-0 font-mono text-2xs break-all whitespace-normal"
								title="Target feature">
								{targetId}
							</Badge>
						)}
						{suggestion.projectId ? (
							<Link
								className="text-xs font-medium text-accent hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
								to={`/projects/${encodeURIComponent(suggestion.projectId)}`}>
								{suggestion.projectId}
							</Link>
						) : (
							<Badge>Fleet-wide</Badge>
						)}
						<TaskReading taskType={suggestion.taskType} />
						<Badge showDot tone={riskTone(suggestion.riskLevel)}>
							{riskLabel(suggestion.riskLevel)}
						</Badge>
						<Badge showDot tone={statusTone(suggestion.status)}>
							{humanizeEnum(suggestion.status)}
						</Badge>
					</div>
				</div>
				<Button
					aria-controls={detailsId}
					aria-expanded={expanded}
					aria-label={`${expanded ? 'Hide details for suggestion' : 'Review suggestion'}: ${suggestion.title}`}
					onClick={onToggle}
					size="compact"
					variant="secondary">
					<DisclosureMarker open={expanded} />
					{expanded ? 'Hide' : 'Review'}
				</Button>
			</div>

			{expanded ? (
				<div className="mt-3 border-t border-border pt-3" id={detailsId}>
					<div className="space-y-3">
						<NarrativeSection title="Suggestion">
							{suggestion.description}
						</NarrativeSection>
						<NarrativeSection title="Reasoning">
							{suggestion.reasoning}
						</NarrativeSection>
						{isFleetWide ? (
							<p className={`text-xs text-muted-foreground ${proseMeasureClass}`}>
								Fleet-wide suggestions are guidance rather than launchable project
								work. Dismiss this suggestion after the guidance has been handled.
							</p>
						) : null}
					</div>
					{launchable ? (
						<HoldForReviewField
							checked={hold}
							className="mt-3"
							onChange={setHold}
							option={suggestion.holdOption}
							subject={suggestion.suggestedRecipe === null ? 'suggestion' : 'recipe'}
						/>
					) : null}
					<div className="mt-3 flex flex-wrap justify-start gap-2 border-t border-border pt-3">
						{launchHref ? (
							<Link
								className={buttonClassName('secondary', undefined, 'compact')}
								to={launchHref}>
								<ExternalLink className="h-3.5 w-3.5" />
								View launch output
							</Link>
						) : null}
						{!isFleetWide ? (
							<Button
								aria-label={`Preview launch for suggestion: ${suggestion.title}`}
								onClick={() => onPreview(suggestion)}
								size="compact"
								title="Show the exact prompt Launch will send"
								variant="secondary">
								<Eye className="h-3.5 w-3.5" />
								Preview
							</Button>
						) : null}
						<Button
							aria-label={`Launch suggestion: ${suggestion.title}`}
							disabled={!launchable}
							onClick={() => onLaunch({ hold, id: suggestion.id })}
							size="compact"
							variant="primary">
							<Play className="h-3.5 w-3.5" />
							Launch
						</Button>
						{suggestion.status === 'pending' ? (
							<Button
								aria-label={`Dismiss suggestion: ${suggestion.title}`}
								onClick={() => onDismiss(suggestion.id)}
								size="compact"
								variant="ghost">
								<Trash2 className="h-3.5 w-3.5" />
								Dismiss
							</Button>
						) : null}
					</div>
					{/* The decision first, the machine output after it: evidence above the bar put
					    Launch below the fold at three of the four desktop sizes. */}
					{suggestion.evidence ? (
						<div className="mt-3 border-t border-border pt-3">
							<DirectorSuggestionEvidence evidence={suggestion.evidence} />
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
