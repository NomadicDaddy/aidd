import { Link } from 'react-router';

import { DiaryFeed } from '../../components/shared/diary/DiaryFeed.tsx';
import { PageHeader } from '../../components/shared/PageHeader.tsx';
import { PageRail } from '../../components/shared/PageRail.tsx';
import { buttonClassName } from '../../components/ui/button.tsx';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.ts';
import { pageRailByContentType } from '../../lib/contentRails.ts';

// Changed by decision: remediation-20261105-diary-design-sweep-p2. The bounded rail, like the other
// left-pinned operational pages: the feed's rows end in an auto time track, which on the full rail
// sat a screen away from its title, so the feed carried an 80rem cap of its own and the PageHeader
// ran 682px (2250x1309) to 992px (2560x1440) past the toolbar and day cards it heads.
const PAGE_RAIL = pageRailByContentType.workflow;

export function DiaryPage() {
	useDocumentTitle('Diary');
	return (
		// Header, toolbar and day cards share the rail's edge; prose keeps its own measure in a row.
		<PageRail className="page-reveal space-y-5" rail={PAGE_RAIL}>
			<PageHeader
				actions={
					<Link
						className={buttonClassName('secondary')}
						to="/scheduled?preset=diary&type=skill&id=diary-entry">
						Schedule diary
					</Link>
				}
				description="Cross-project narrative entries and a unified activity timeline — runs, skills, recipes, director cycles, and releases."
				title="Diary"
			/>
			<DiaryFeed emptyMessage="No diary entries or activity recorded yet." showProject />
		</PageRail>
	);
}
