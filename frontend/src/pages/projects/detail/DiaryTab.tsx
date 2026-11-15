import { default as PenLine } from 'lucide-react/dist/esm/icons/pen-line';

import { DiaryFeed } from '../../../components/shared/diary/DiaryFeed.tsx';
import { dayKeyFromMs, hasEntryForDay } from '../../../components/shared/diary/diaryItems.ts';
import { PageRail } from '../../../components/shared/PageRail.tsx';
import { TabIntro } from '../../../components/shared/TabIntro.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { useDiaryEntries, useWriteDiaryEntry } from '../../../hooks/useDiary.ts';
import { useNow } from '../../../hooks/useNow.ts';
import { pageRailByContentType } from '../../../lib/contentRails.ts';

const TAB_RAIL = pageRailByContentType.timeline;

export function DiaryTab({ projectPath }: { projectName: string; projectPath: string }) {
	const writeEntry = useWriteDiaryEntry(projectPath);
	const entriesQuery = useDiaryEntries(projectPath);
	const entries = entriesQuery.data?.pages.flatMap((page) => page.entries) ?? [];
	const hasTodayEntry = hasEntryForDay(entries, dayKeyFromMs(useNow(false)));
	const actionLabel = hasTodayEntry ? 'Update today’s entry' : 'Write today’s entry';

	return (
		// A timeline composition inside the project page's full rail, so the tab bounds the feed
		// the way /diary does: on the full rail each activity time sat across the rail from its title
		// (remediation-20261105-diary-design-sweep-p2). Prose inside each entry keeps its own cap.
		<PageRail rail={TAB_RAIL}>
			<DiaryFeed
				activityDisclosureLimit={8}
				emptyMessage="No diary entries yet — write today’s entry to get started."
				filterHeader={<TabIntro title="Diary" />}
				headerAction={
					<Button
						disabled={writeEntry.isPending}
						onClick={() => writeEntry.mutate()}
						variant="primary">
						<PenLine className="h-4 w-4" />
						{writeEntry.isPending ? 'Starting…' : actionLabel}
					</Button>
				}
				projectPath={projectPath}
			/>
		</PageRail>
	);
}
