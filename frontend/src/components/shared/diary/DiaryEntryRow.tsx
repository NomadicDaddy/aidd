import { default as NotebookPen } from 'lucide-react/dist/esm/icons/notebook-pen';
import { useId, useState } from 'react';
import { Link } from 'react-router';

import type { DiaryEntry } from '../../../api/types.ts';
import type { DiaryTimelineColumns } from './diaryTimelineColumns.ts';

import { cn } from '../../../lib/cn.ts';
import { touchTargetTextClass } from '../../../lib/touchTarget.ts';
import { proseMeasureClass } from '../../../lib/typography.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { DisclosureMarker } from '../DisclosureMarker.tsx';
import { MarkdownContent } from '../MarkdownContent.tsx';

/**
 * A narrative entry as a row of its day card, on the feed's shared tracks.
 *
 * Changed by decision: remediation-20261105-diary-design-sweep-p2. Each entry used to be an outlined
 * panel of its own spanning the feed, with its title and summary capped at the prose measure, so
 * about 65% of every panel was empty and an entry cost 138-158px at 2250x1309, where a row costs 56. As a row it takes the kind track ('Entry'), the status track (its phase), the
 * project track and the title track (title over a one-line summary, with Read entry beside it as an
 * activity row's Read full summary sits). An entry is dated by its day, so its trailing track is
 * empty where an activity row keeps its time.
 */
export function DiaryEntryRow({
	columns,
	entry,
}: {
	columns: DiaryTimelineColumns;
	entry: DiaryEntry;
}) {
	const [expanded, setExpanded] = useState(false);
	const detailsId = useId();
	return (
		<li className="col-span-full grid grid-cols-subgrid items-start px-3 py-2">
			<div className="flex min-w-0 flex-wrap items-center gap-2 @min-[45rem]:contents">
				<EntryLeadTracks columns={columns} entry={entry} />
				<EntryTitleTrack
					detailsId={detailsId}
					entry={entry}
					expanded={expanded}
					onToggle={() => setExpanded((prev) => !prev)}
				/>
			</div>
			{expanded ? <EntryDetails entry={entry} id={detailsId} /> : null}
		</li>
	);
}

/** The kind, status and project tracks, each only where the feed shows that column. */
function EntryLeadTracks({ columns, entry }: { columns: DiaryTimelineColumns; entry: DiaryEntry }) {
	return (
		<>
			{columns.kind ? (
				<span className="min-w-0">
					<Badge tone="neutral">
						<NotebookPen aria-hidden="true" className="h-3 w-3" />
						Entry
					</Badge>
				</span>
			) : null}
			{columns.status ? (
				<span className="min-w-0">
					{entry.phase ? <Badge tone="neutral">{entry.phase}</Badge> : null}
				</span>
			) : null}
			{columns.project ? (
				<Link
					className={`w-full min-w-0 truncate text-xs text-muted-foreground hover:text-accent hover:underline @min-[45rem]:w-auto ${touchTargetTextClass}`}
					title={entry.projectName}
					to={`/projects/${encodeURIComponent(entry.projectId)}`}>
					{entry.projectName}
				</Link>
			) : null}
		</>
	);
}

/**
 * The title over a one-line summary, with Read entry beside it. Read entry stays in the title
 * track, laid out as DiaryTimelineDetail lays out Read full summary. In the trailing `auto` track
 * it widened that track for every row: each time moved left and each activity disclosure wrapped.
 */
function EntryTitleTrack({
	detailsId,
	entry,
	expanded,
	onToggle,
}: {
	detailsId: string;
	entry: DiaryEntry;
	expanded: boolean;
	onToggle: () => void;
}) {
	return (
		<div className="min-w-0 flex-1 basis-48 @min-[45rem]:basis-auto">
			<div className="@container">
				<div className="items-end gap-2 @min-[45rem]:grid @min-[45rem]:grid-cols-[minmax(0,1fr)_auto]">
					<EntryHeading entry={entry} expanded={expanded} />
					<Button
						aria-controls={detailsId}
						aria-expanded={expanded}
						aria-label={`${expanded ? 'Hide entry' : 'Read entry'}: ${entry.title}`}
						className="mt-1 @min-[45rem]:mt-0"
						onClick={onToggle}
						size="compact"
						variant="ghost">
						<DisclosureMarker open={expanded} />
						{expanded ? 'Hide' : 'Read entry'}
					</Button>
				</div>
			</div>
		</div>
	);
}

/** The title over the summary, which stays to one line until the entry is expanded. */
function EntryHeading({ entry, expanded }: { entry: DiaryEntry; expanded: boolean }) {
	return (
		<div className="min-w-0">
			<h3 className="font-semibold break-words text-foreground">{entry.title}</h3>
			{entry.summary ? (
				<p
					className={cn(
						'break-words text-muted-foreground',
						proseMeasureClass,
						!expanded && 'line-clamp-1',
					)}>
					{entry.summary}
				</p>
			) : null}
		</div>
	);
}

/** The entry's body, and the run that wrote it when one did. */
function EntryDetails({ entry, id }: { entry: DiaryEntry; id: string }) {
	return (
		<div className="col-span-full mt-2 border-t border-border pt-3" id={id}>
			{/* `idPrefix`: the timeline expands many entries into one document, and two entries that
			    both open with a "Summary" heading would otherwise claim the same id — the first takes
			    every anchor and the second is unreachable. */}
			<MarkdownContent
				baseLevel={4}
				idPrefix={entry.id}
				markdown={entry.bodyMd}
				measure="prose"
				variant="embedded"
			/>
			{entry.generatedBy ? (
				<Link
					className={`mt-3 text-xs text-muted-foreground hover:underline ${touchTargetTextClass}`}
					to={`/pipeline-sessions/${entry.generatedBy}`}>
					View generating run
				</Link>
			) : null}
		</div>
	);
}
