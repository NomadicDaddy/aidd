import { default as Activity } from 'lucide-react/dist/esm/icons/activity';
import { default as BookOpen } from 'lucide-react/dist/esm/icons/book-open';
import { default as Bug } from 'lucide-react/dist/esm/icons/bug';
import { default as Code2 } from 'lucide-react/dist/esm/icons/code-2';
import { default as FileJson } from 'lucide-react/dist/esm/icons/file-json';
import { default as Flag } from 'lucide-react/dist/esm/icons/flag';
import { default as GitBranch } from 'lucide-react/dist/esm/icons/git-branch';
import { default as History } from 'lucide-react/dist/esm/icons/history';
import { default as LayoutDashboard } from 'lucide-react/dist/esm/icons/layout-dashboard';
import { default as ListChecks } from 'lucide-react/dist/esm/icons/list-checks';
import { default as MessageCircle } from 'lucide-react/dist/esm/icons/message-circle';
import { default as Network } from 'lucide-react/dist/esm/icons/network';
import { default as NotebookPen } from 'lucide-react/dist/esm/icons/notebook-pen';
import { default as Settings2 } from 'lucide-react/dist/esm/icons/settings-2';
import { default as ShieldAlert } from 'lucide-react/dist/esm/icons/shield-alert';
import { default as ShieldCheck } from 'lucide-react/dist/esm/icons/shield-check';
import { Suspense } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { AppLaunchControl } from '../../components/shared/AppLaunchControl.tsx';
import { FilePath } from '../../components/shared/FilePath.tsx';
import { LoadingState } from '../../components/shared/LoadingState.tsx';
import { PageHeader } from '../../components/shared/PageHeader.tsx';
import { PageRail } from '../../components/shared/PageRail.tsx';
import { TabIntro } from '../../components/shared/TabIntro.tsx';
import { TabList, TabPanel } from '../../components/ui/tabs.tsx';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.ts';
import {
	useProject,
	useProjectGitStatus,
	useProjectInterview,
	useProjectReports,
} from '../../hooks/useProjects.ts';
import { pageRailByContentType } from '../../lib/contentRails.ts';
import { traceDataMovement } from '../../lib/dataMovementTrace.ts';
import { liveSearchParams } from '../../lib/liveSearchParams.ts';
import { ActiveRunsBanner } from './detail/ActiveRunsBanner.tsx';
import { BlueprintImplementationCard } from './detail/BlueprintImplementationCard.tsx';
import {
	ArtifactsTab,
	AuditsTab,
	CodeTab,
	DependencyGraphTab,
	DiaryTab,
	FeaturesTab,
	HistoryTab,
	InterviewTab,
	LazyTabFallback,
	ManagementTab,
	MilestonesTab,
	NotesTab,
	ProfileTab,
	ReportsTab,
	RepositoryTab,
	RunsTab,
} from './detail/lazyTabs.tsx';
import { MaturityOverview } from './detail/MaturityOverview.tsx';
import { OverviewSummary } from './detail/OverviewSummary.tsx';
import { OverviewMetadata } from './detail/OverviewTab.tsx';
import {
	type DetailTab,
	projectDetailTabSearchParams,
	useProjectDetailTab,
} from './detail/projectDetailNavigation.ts';
import { ProjectStatusStrip } from './detail/ProjectStatusStrip.tsx';
import { RecentActivity } from './detail/RecentActivity.tsx';
import { useCanonicalProjectRoute } from './detail/useCanonicalProjectRoute.ts';
import { useInterviewDrafts } from './detail/useInterviewDrafts.ts';
import { OpenInTerminalButton } from './OpenInTerminalButton.tsx';
import { projectDetailState } from './projectDetailState.ts';
import { ProjectUnavailable } from './ProjectUnavailable.tsx';

const PAGE_RAIL = pageRailByContentType.data;

const PROJECT_TABS = [
	{ icon: LayoutDashboard, id: 'overview', label: 'Overview' },
	{ icon: ListChecks, id: 'features', label: 'Features' },
	{ icon: Flag, id: 'milestones', label: 'Milestones' },
	{ icon: Network, id: 'dependencies', label: 'Dependencies' },
	{ icon: Activity, id: 'runs', label: 'Runs' },
	{ icon: History, id: 'history', label: 'History' },
	{ icon: GitBranch, id: 'repository', label: 'Repository' },
	{ icon: Code2, id: 'code', label: 'Code' },
	{ icon: BookOpen, id: 'diary', label: 'Diary' },
	{ icon: NotebookPen, id: 'notes', label: 'Notes' },
	{ icon: FileJson, id: 'artifacts', label: 'Artifacts' },
	{ icon: MessageCircle, id: 'interview', label: 'Interview' },
	{ icon: Bug, id: 'reports', label: 'Reports' },
	{ icon: ShieldAlert, id: 'audits', label: 'Audits' },
	{ icon: ShieldCheck, id: 'profile', label: 'Profile' },
	{ icon: Settings2, id: 'management', label: 'Management' },
] as const satisfies readonly {
	icon: typeof FileJson;
	id: DetailTab;
	label: string;
}[];

export function ProjectDetailPage() {
	const params = useParams();
	const project = useProject(params.id);
	const gitStatus = useProjectGitStatus(params.id);
	const interview = useProjectInterview(params.id);
	const reports = useProjectReports(params.id);
	const [searchParams, setSearchParams] = useSearchParams();
	const canonicalRouteId = project.data?.routeId;
	const interviewDrafts = useInterviewDrafts(project.data?.id);
	useCanonicalProjectRoute(params.id, canonicalRouteId);
	const tab = useProjectDetailTab(searchParams, setSearchParams);
	useDocumentTitle(project.data ? `${project.data.name} · Projects` : 'Project');
	const detail = project.data;
	if (projectDetailState(project) === 'unavailable') {
		return <ProjectUnavailable error={project.error} onRetry={() => void project.refetch()} />;
	}
	if (!detail) {
		return <LoadingState message="Loading project…" />;
	}
	const artifactCheckSummary = detail.metadata.artifactCheck;
	return (
		<PageRail className="page-reveal @container space-y-5" rail={PAGE_RAIL}>
			<PageHeader
				actions={
					<div className="flex flex-wrap items-center gap-1.5">
						<AppLaunchControl projectId={detail.id} />
						<OpenInTerminalButton path={detail.path} />
					</div>
				}
				breadcrumb={{ label: 'Projects', to: '/projects' }}
				description={<FilePath className="break-all" path={detail.path} />}
				helpSlug="projects"
				title={detail.name}
			/>
			{/* The header, status strip and tab strip stay on the full rail on every tab. The Audits
			    tab once narrowed the last two to the 80rem column, which left the header's actions
			    ~520px past the inventory at 2250 and made the 16-tab strip overflow; AuditsTab's own
			    root carries the column for its content. */}
			<ProjectStatusStrip gitStatus={gitStatus.data?.status} project={detail} />
			<ActiveRunsBanner projectPath={detail.path} />
			<TabList
				activeTab={tab}
				ariaLabel="Project sections"
				density="compact"
				idPrefix="project-detail"
				onChange={(nextTab) => {
					traceDataMovement({
						category: 'event',
						layer: 'ui',
						operation: 'project.tab.change',
						source: 'ProjectDetailPage',
						summary: { projectId: detail.id, tab: nextTab },
					});
					setSearchParams(projectDetailTabSearchParams(liveSearchParams(), nextTab), {
						replace: false,
					});
				}}
				tabs={PROJECT_TABS}
			/>
			<TabPanel activeTab={tab} id="overview" idPrefix="project-detail">
				<div className="@container space-y-4">
					{/* Every tab on this page opens with the same orienting line. Overview and
					    Features were the two that opened straight into content, so a reader landing
					    on either had no line telling them what they were looking at. */}
					<TabIntro
						description="Delivery posture, maturity, declared metadata, and the most recent aidd activity for this project."
						title="Overview"
					/>
					<BlueprintImplementationCard project={detail} />
					<MaturityOverview
						maturity={detail.maturityDetail}
						projectId={detail.id}
						projectPath={detail.path}
						release={{
							deploymentExpected: detail.metadata.profile.deployment !== 'local',
							evidence: detail.releaseEvidence,
						}}
					/>
					<OverviewSummary project={detail} />
					<OverviewMetadata
						metadata={detail.metadata}
						recentActivity={
							<RecentActivity metadata={detail.metadata} projectPath={detail.path} />
						}
					/>
				</div>
			</TabPanel>
			<Suspense fallback={<LazyTabFallback />}>
				<TabPanel activeTab={tab} id="features" idPrefix="project-detail">
					<FeaturesTab
						features={detail.features}
						projectId={detail.id}
						projectPath={detail.path}
						roadmap={detail.metadata.roadmap}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="milestones" idPrefix="project-detail">
					<MilestonesTab projectId={detail.id} />
				</TabPanel>
				<TabPanel activeTab={tab} id="dependencies" idPrefix="project-detail">
					<DependencyGraphTab
						features={detail.features}
						projectId={detail.id}
						projectPath={detail.path}
						roadmap={detail.metadata.roadmap}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="runs" idPrefix="project-detail">
					<RunsTab
						localIterations={detail.metadata.localIterations}
						localRuns={detail.metadata.localRuns}
						projectPath={detail.path}
						usage={detail.metadata.usage}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="history" idPrefix="project-detail">
					<HistoryTab
						features={detail.features}
						localIterations={detail.metadata.localIterations}
						localRuns={detail.metadata.localRuns}
						projectId={detail.id}
						projectPath={detail.path}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="repository" idPrefix="project-detail">
					<RepositoryTab gitStatus={gitStatus.data?.status} projectId={detail.id} />
				</TabPanel>
				<TabPanel activeTab={tab} id="code" idPrefix="project-detail">
					<CodeTab projectId={detail.id} />
				</TabPanel>
				<TabPanel activeTab={tab} id="diary" idPrefix="project-detail">
					<DiaryTab projectName={detail.name} projectPath={detail.path} />
				</TabPanel>
				<TabPanel activeTab={tab} id="notes" idPrefix="project-detail">
					<NotesTab projectId={detail.id} />
				</TabPanel>
				<TabPanel activeTab={tab} id="artifacts" idPrefix="project-detail">
					<ArtifactsTab
						artifactCheck={artifactCheckSummary}
						artifactHealth={detail.artifactHealth}
						maturity={detail.maturityDetail}
						projectId={detail.id}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="interview" idPrefix="project-detail">
					<InterviewTab
						draftAnswers={interviewDrafts.drafts}
						interview={interview.data}
						isError={interview.isError}
						isLoading={interview.isLoading}
						onDraftChange={interviewDrafts.updateDraft}
						onDraftSubmitted={interviewDrafts.clearDraft}
						projectId={detail.id}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="reports" idPrefix="project-detail">
					<ReportsTab
						features={detail.features}
						isError={reports.isError}
						isLoading={reports.isLoading}
						projectId={detail.id}
						reports={reports.data}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="audits" idPrefix="project-detail">
					<AuditsTab
						features={detail.features}
						projectId={detail.id}
						projectName={detail.name}
					/>
				</TabPanel>
				<TabPanel activeTab={tab} id="profile" idPrefix="project-detail">
					<ProfileTab profile={detail.metadata.profile} projectId={detail.id} />
				</TabPanel>
				<TabPanel activeTab={tab} id="management" idPrefix="project-detail">
					<ManagementTab project={detail} />
				</TabPanel>
			</Suspense>
		</PageRail>
	);
}
