import { Link, useSearchParams } from 'react-router';

import type { AuditsTab } from './auditsUtils.ts';

import { PageHeader } from '../../components/shared/PageHeader.tsx';
import { PageRail } from '../../components/shared/PageRail.tsx';
import { buttonClassName } from '../../components/ui/button.tsx';
import { TabList, TabPanel } from '../../components/ui/tabs.tsx';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.ts';
import { pageRailByContentType } from '../../lib/contentRails.ts';
import { liveSearchParams } from '../../lib/liveSearchParams.ts';
import { auditsTabSearchParams, readAuditsTab } from './auditsNavigation.ts';
import { ApplicabilityTab } from './tabs/ApplicabilityTab.tsx';
import { CatalogTab } from './tabs/CatalogTab.tsx';
import { OverridesTab } from './tabs/OverridesTab.tsx';

const PAGE_RAIL = pageRailByContentType.catalog;

const TABS = [
	{ id: 'catalog', label: 'Catalog' },
	{ id: 'applicability', label: 'Applicability' },
	{ id: 'overrides', label: 'Project Overrides' },
] as const satisfies readonly { id: AuditsTab; label: string }[];

export function AuditsPage() {
	useDocumentTitle('Audits');
	const [searchParams, setSearchParams] = useSearchParams();
	const activeTab = readAuditsTab(searchParams.get('tab'));
	const changeTab = (tab: AuditsTab): void => {
		setSearchParams(auditsTabSearchParams(liveSearchParams(), tab), { replace: false });
	};

	return (
		<PageRail className="page-reveal space-y-5" rail={PAGE_RAIL}>
			<PageHeader
				actions={
					<Link className={buttonClassName('secondary')} to="/scheduled?type=audit">
						Schedule audit
					</Link>
				}
				description="Audit definitions, applicability matrix, and per-project overrides."
				helpSlug="audits"
				title="Audits"
			/>
			<TabList
				activeTab={activeTab}
				ariaLabel="Audits sections"
				density="compact"
				idPrefix="audits"
				onChange={changeTab}
				tabs={TABS}
			/>
			<TabPanel activeTab={activeTab} id="catalog" idPrefix="audits">
				<CatalogTab onJumpToMatrix={() => changeTab('applicability')} />
			</TabPanel>
			<TabPanel activeTab={activeTab} id="applicability" idPrefix="audits">
				<ApplicabilityTab />
			</TabPanel>
			<TabPanel activeTab={activeTab} id="overrides" idPrefix="audits">
				<OverridesTab />
			</TabPanel>
		</PageRail>
	);
}
