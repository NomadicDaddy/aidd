import { default as PenLine } from 'lucide-react/dist/esm/icons/pen-line';

import { DiaryFeed } from '../../../components/shared/diary/DiaryFeed.tsx';
import { dayKeyFromMs, hasEntryForDay } from '../../../components/shared/diary/diaryItems.ts';
import { TabIntro } from '../../../components/shared/TabIntro.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { useDiaryEntries, useWriteDiaryEntry } from '../../../hooks/useDiary.ts';
import { useNow } from '../../../hooks/useNow.ts';

export function DiaryTab({ projectPath }: { projectName: string; projectPath: string }) {
	const writeEntry = useWriteDiaryEntry(projectPath);
	const entriesQuery = useDiaryEntries(projectPath);
	const entries = entriesQuery.data?.pages.flatMap((page) => page.entries) ?? [];
	const hasTodayEntry = hasEntryForDay(entries, dayKeyFromMs(useNow(false)));
	const actionLabel = hasTodayEntry ? 'Update today’s entry' : 'Write today’s entry';

	return (
		<div>
			{/* The feed takes the project page's rail, the width its sibling tabs already use; it
			    no longer carries a cap of its own (remediation-20261105-diary-design-sweep-p2).
			    Prose inside each entry keeps its own reading cap. */}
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
		</div>
	);
}
