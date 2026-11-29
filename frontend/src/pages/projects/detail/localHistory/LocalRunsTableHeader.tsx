import { SortableColumnHeader } from '../../../../components/shared/SortableColumnHeader.tsx';
import { tableHeadClass } from '../../../../lib/tableStyles.ts';

export type LocalRunSortKey = 'duration' | 'result' | 'started';

export function LocalRunsTableHeader({
	onSort,
	sort,
}: {
	onSort: (key: LocalRunSortKey) => void;
	sort: { direction: 'asc' | 'desc'; key: LocalRunSortKey };
}) {
	return (
		<>
			{/* Started is fixed, not a share: the en-US formatDate label ("Nov 13, 2026, 11:17 PM")
			    measures 130px at text-xs, so w-44 fits it on one line with its px-4 padding, where
			    12% left 121px at 2250 and 106px at 1440 and orphaned the meridiem. The width does
			    this, not nowrap: formatDate follows the browser locale, and a longer label must wrap
			    inside the column rather than paint over Execution target. Result gives up the slack
			    (its badges measured 129px in a 275px track); Execution target keeps 26% for its chip
			    row. Summary takes what remains. */}
			<colgroup>
				<col className="w-11" />
				<col className="w-44" />
				<col className="w-[26%]" />
				<col className="w-[20%]" />
				<col className="w-28" />
				<col />
			</colgroup>
			<thead className={tableHeadClass}>
				<tr>
					<th className="w-8 px-2 py-3" scope="col">
						<span className="sr-only">Expand</span>
					</th>
					<SortableColumnHeader
						activeDir={sort.direction}
						activeKey={sort.key}
						className="px-4 py-3"
						label="Started"
						onSort={onSort}
						sortKey="started"
					/>
					<th className="px-4 py-3" scope="col">
						Execution target
					</th>
					<SortableColumnHeader
						activeDir={sort.direction}
						activeKey={sort.key}
						className="px-4 py-3"
						label="Result"
						onSort={onSort}
						sortKey="result"
					/>
					<SortableColumnHeader
						activeDir={sort.direction}
						activeKey={sort.key}
						className="px-4 py-3 whitespace-nowrap"
						label="Duration"
						onSort={onSort}
						sortKey="duration"
					/>
					<th className="px-4 py-3" scope="col">
						Summary
					</th>
				</tr>
			</thead>
		</>
	);
}
