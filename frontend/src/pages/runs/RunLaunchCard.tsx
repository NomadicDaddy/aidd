import { default as Play } from 'lucide-react/dist/esm/icons/play';

import type { RunMode } from '../../api/types.ts';
import type { LaunchTargetValue } from '../../api/types/launchDefaults.ts';

import { FilePath } from '../../components/shared/FilePath.tsx';
import { LaunchTargetControl } from '../../components/shared/LaunchTargetControl.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardHeader } from '../../components/ui/card.tsx';
import { Input } from '../../components/ui/input.tsx';
import { cn } from '../../lib/cn.ts';
import { traceDataMovement } from '../../lib/dataMovementTrace.ts';
import { selectClass } from '../../lib/formStyles.ts';
import { toneText } from '../../lib/tones.ts';
import { AuditRunSelection } from './AuditRunSelection.tsx';

function RecordRefusal({ message }: { message: null | string }) {
	if (message === null) return null;
	return (
		<p className={`text-xs ${toneText.red}`} id="launch-record-refusal" role="alert">
			{message}
		</p>
	);
}

function ExtraArgsField({
	onChange,
	refused,
	value,
}: {
	onChange: (value: string) => void;
	refused: boolean;
	value: string;
}) {
	return (
		<label className="flex max-w-[68ch] min-w-56 flex-1 flex-col gap-1 text-xs text-muted-foreground">
			Additional CLI args
			<Input
				aria-describedby={refused ? 'launch-record-refusal' : undefined}
				aria-invalid={refused || undefined}
				aria-label="Additional CLI args"
				className="w-full"
				onChange={(event) => onChange(event.target.value)}
				placeholder="Additional CLI args (e.g. --timeout 43200)"
				value={value}
			/>
		</label>
	);
}

export function RunLaunchCard({
	auditName,
	disabled,
	extraArgs,
	launchTarget,
	mode,
	onAuditNameChange,
	onExtraArgsChange,
	onLaunch,
	onLaunchTargetChange,
	onModeChange,
	onProjectDirChange,
	projectDir,
	projectError,
	projects,
	recordRefusal,
	selectedLaunchProject,
}: {
	auditName: string;
	disabled: boolean;
	extraArgs: string;
	launchTarget: LaunchTargetValue;
	mode: RunMode;
	onAuditNameChange: (value: string) => void;
	onExtraArgsChange: (value: string) => void;
	onLaunch: () => void;
	onLaunchTargetChange: (value: LaunchTargetValue) => void;
	onModeChange: (mode: RunMode) => void;
	onProjectDirChange: (value: string) => void;
	projectDir: string;
	projectError: boolean;
	projects: { id: string; name: string; path: string }[];
	/** Why the last launch was refused over the record its args name. */
	recordRefusal: null | string;
	selectedLaunchProject: { name: string; path: string } | undefined;
}) {
	return (
		<Card className="space-y-2">
			{/* The section title belongs to the card, not to the page background above it — the
			    house header row (icon + title) is what Dashboard and Director use at this type step. */}
			<CardHeader
				className="mb-3"
				icon={<Play aria-hidden="true" className="h-4 w-4 text-accent" />}
				title="Launch Run"
			/>
			<div className="flex flex-wrap items-end gap-3">
				<label className="flex max-w-[36ch] min-w-44 flex-1 flex-col gap-1 text-xs text-muted-foreground">
					Project
					<select
						aria-errormessage={projectError ? 'launch-project-error' : undefined}
						aria-invalid={projectError || undefined}
						aria-label="Project to launch"
						className={selectClass}
						onChange={(event) => {
							traceDataMovement({
								category: 'event',
								layer: 'ui',
								operation: 'runs.launch.project.change',
								source: 'RunsPage',
								summary: { selected: event.target.value.length > 0 },
							});
							onProjectDirChange(event.target.value);
						}}
						value={projectDir}>
						<option value="">Select project</option>
						{projects.map((project) => (
							<option key={project.id} value={project.path}>
								{project.name}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-32 flex-col gap-1 text-xs text-muted-foreground">
					Run mode
					<select
						aria-label="Run mode"
						className={cn(selectClass, 'min-w-32')}
						onChange={(event) => {
							traceDataMovement({
								category: 'event',
								layer: 'ui',
								operation: 'runs.launch.mode.change',
								source: 'RunsPage',
								summary: { mode: event.target.value },
							});
							onModeChange(event.target.value as RunMode);
						}}
						value={mode}>
						<option value="coding">Coding</option>
						<option value="audit">Audit</option>
						<option value="todo">Todo</option>
						<option value="triumvirate">Triumvirate</option>
						<option value="validate">Validate</option>
					</select>
				</label>
				{mode === 'audit' && (
					<AuditRunSelection onChange={onAuditNameChange} value={auditName} />
				)}
				<ExtraArgsField
					onChange={onExtraArgsChange}
					refused={recordRefusal !== null}
					value={extraArgs}
				/>
				<div className="flex flex-wrap items-center gap-3 sm:ml-auto">
					{/* Triumvirate launches configure all four roles in the dedicated panel below. */}
					{mode !== 'triumvirate' ? (
						<LaunchTargetControl
							mode={mode}
							onChange={onLaunchTargetChange}
							projectDir={projectDir}
							size="default"
							value={launchTarget}
						/>
					) : null}
					<Button disabled={disabled} onClick={onLaunch} variant="primary">
						<Play className="h-4 w-4" />
						Launch
					</Button>
				</div>
			</div>
			{projectError && (
				<p className={`text-xs ${toneText.red}`} id="launch-project-error" role="alert">
					Select a project before launching
				</p>
			)}
			<RecordRefusal message={recordRefusal} />
			{selectedLaunchProject && (
				// Only the resolved path: 'Selected: {name}' restated the value the select
				// already displays, in a third teal that competed with the Launch button.
				<p aria-live="polite" className="min-w-0">
					<FilePath
						className="block truncate text-xs text-muted-foreground"
						path={selectedLaunchProject.path}
					/>
				</p>
			)}
		</Card>
	);
}
