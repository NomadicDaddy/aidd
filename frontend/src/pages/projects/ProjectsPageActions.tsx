import { default as Grid2X2 } from 'lucide-react/dist/esm/icons/grid-2-x-2';
import { default as List } from 'lucide-react/dist/esm/icons/list';
import { default as PackagePlus } from 'lucide-react/dist/esm/icons/package-plus';
import { default as Plus } from 'lucide-react/dist/esm/icons/plus';
import { default as Table2 } from 'lucide-react/dist/esm/icons/table-2';
import { Link } from 'react-router';

import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { SegmentedControl } from '../../components/ui/segmented-control.tsx';

export function ProjectsPageActions({
	importOpen,
	intakeOpen,
	newOpen,
	onToggleImport,
	onToggleNew,
	projectView,
	setProjectView,
}: {
	importOpen: boolean;
	intakeOpen: boolean;
	newOpen: boolean;
	onToggleImport: () => void;
	onToggleNew: () => void;
	projectView: 'cards' | 'table';
	setProjectView: (view: 'cards' | 'table') => void;
}) {
	return (
		// PageHeader owns the responsive wrap. Keeping this cluster intact with the compact spacing
		// step lets every desktop label fit beside freshness in the 736px content column.
		<div className="flex flex-nowrap items-center gap-1">
			{/* The page's one primary at rest — going teal only once the intake panel is open would
			    leave the resting header with no primary at all while the card grid below it carries
			    one teal Start per project. `aria-pressed` carries the open state, so tone does not
			    have to. While the intake is open it steps down to secondary, as Import Existing
			    does, so the intake's own submit holds the one primary plate: open, this button only
			    closes the form being filled in, and as the teal it drew the eye away from the
			    form's own Create (remediation-20261105-intake-from-github-design-sweep-p2). */}
			<Button
				aria-label="New project"
				aria-pressed={newOpen}
				onClick={onToggleNew}
				variant={newOpen ? 'secondary' : 'primary'}>
				<Plus className="h-4 w-4" />
				<span className="hidden sm:inline">New Project</span>
			</Button>
			{/* A shortcut into the intake panel's Ingest lane, not a peer of the primary entry
			    point: as a second `primary` it lit teal at the same time as the panel's own
			    "Ingest Existing" tab, two controls rendering one state. `secondary` rather than
			    `ghost` says the same thing — it is not the teal — while keeping the run of four
			    at one weight. As the only borderless label between two bordered ones, `ghost`
			    read as a gap punched through the group rather than as a lower priority. */}
			<Button
				aria-label="Import existing projects"
				aria-pressed={importOpen}
				onClick={onToggleImport}
				variant="secondary">
				<PackagePlus className="h-4 w-4" />
				<span className="hidden lg:inline">Import Existing</span>
			</Button>
			<Link
				aria-label="Open profile matrix"
				// Icon-only below `lg`, so `px-3` around a 16px glyph left it 42px wide against a
				// 44px height. `min-w-11` rather than a width, so the label still sizes it at `lg`.
				className={buttonClassName('secondary', 'max-sm:min-w-11')}
				to="/projects/profile-matrix">
				{/* Not `list`. That glyph is half of the SegmentedControl's grid/list pair sitting
				    ~40px to the right, so the row offered the same mark twice — once to change the
				    view, once to change the route — and diluted the one pairing the toggle depends
				    on. `table-2` is what the profile-matrix route actually renders. */}
				<Table2 className="h-4 w-4" />
				<span className="hidden lg:inline">Profile Matrix</span>
			</Link>
			<SegmentedControl
				ariaLabel="Project view"
				className="w-auto"
				onChange={setProjectView}
				options={[
					{
						ariaLabel: 'Card view',
						disabled: intakeOpen,
						label: <Grid2X2 className="h-4 w-4" />,
						title: 'Card view',
						value: 'cards',
					},
					{
						ariaLabel: 'Table view',
						disabled: intakeOpen,
						label: <List className="h-4 w-4" />,
						title: 'Table view',
						value: 'table',
					},
				]}
				value={projectView}
			/>
		</div>
	);
}
