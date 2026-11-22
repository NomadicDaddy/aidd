import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import type { ProjectCreateMode, ProjectRecommendResult } from '../../api/types.ts';
import type { LaunchTargetValue } from '../../api/types/launchDefaults.ts';
import type { ProjectTemplateSummary } from '../../api/types/settings.ts';

import { FieldRow } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { useCreateProject, useRecommendProjectMode } from '../../hooks/useProjects.ts';
import { useSettingsConfig } from '../../hooks/useSettings.ts';
import { selectClass } from '../../lib/formStyles.ts';
import { BlueprintOnlyToggle } from './BlueprintOnlyToggle.tsx';
import { ProjectAdvisorRecommendation } from './ProjectAdvisorRecommendation.tsx';
import { ProjectCreateActions } from './ProjectCreateActions.tsx';
import { GithubRepoField, ProjectTemplatePicker } from './ProjectCreateSourceFields.tsx';
import {
	baseCreateBlockers,
	buildSpec,
	createBlockers,
	NAME_PATTERN,
	type SpecKind,
	specPathError,
} from './projectNewPanelUtils.ts';
import { ProjectSpecField } from './ProjectSpecField.tsx';
import { useGithubTemplateSource } from './useGithubTemplateSource.ts';

export function ProjectCreateLane({
	lane,
	onClose,
	onSwitchToIngest,
	templates,
}: {
	lane: 'fresh' | 'github' | 'template';
	onClose: () => void;
	onSwitchToIngest: () => void;
	templates: ProjectTemplateSummary[];
}) {
	const settings = useSettingsConfig();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const recommend = useRecommendProjectMode();

	const roots = settings.data?.applicationRoots ?? [];
	const firstRoot = settings.data?.applicationRoots[0] ?? '';
	const [name, setName] = useState('');
	const [description, setDescription] = useState('');
	const [descriptionTouched, setDescriptionTouched] = useState(false);
	// Unchosen fields fall back to the first configured root and the first template, derived here
	// rather than copied into state by an effect.
	const [chosenRoot, setRoot] = useState('');
	const root = chosenRoot || firstRoot;
	const [chosenTemplateName, setTemplateName] = useState('');
	const templateName = chosenTemplateName || (templates[0]?.name ?? '');
	const [specKind, setSpecKind] = useState<SpecKind>('none');
	const [specText, setSpecText] = useState('');
	const [specPath, setSpecPath] = useState('');
	const [recommendation, setRecommendation] = useState<null | ProjectRecommendResult>(null);
	const [launchTarget, setLaunchTarget] = useState<LaunchTargetValue>({});
	const [stopBeforeImplementation, setStopBeforeImplementation] = useState(true);
	const github = useGithubTemplateSource(name, setName);

	const selectedTemplate =
		lane === 'template'
			? (templates.find((template) => template.name === templateName) ?? templates[0] ?? null)
			: null;
	const nameError =
		name.length > 0 && !NAME_PATTERN.test(name)
			? 'Use letters, digits, dot, underscore, or hyphen only.'
			: null;

	const trimmedDescription = description.trim();
	const requiresDescription = selectedTemplate?.requiresDescription ?? false;
	const descriptionMissing = requiresDescription && trimmedDescription.length === 0;
	const advisorNeedsSpec = specKind === 'none';

	// One list decides both whether Create runs and what the footer says it still needs, so a
	// disabled Create always says why (remediation-20261122-create-lane-says-why-the-spec-path-is-refused).
	const laneState = {
		applicationRoots: roots,
		descriptionMissing,
		githubIncomplete: github.incomplete,
		lane,
		name,
		root,
		specKind,
		specPath,
		specText,
		templateMissing: selectedTemplate === null,
	};
	const missing = createBlockers(laneState);
	const createDisabled = missing.length > 0 || createProject.isPending;
	const advisorDisabled =
		baseCreateBlockers(laneState).length > 0 ||
		advisorNeedsSpec ||
		createProject.isPending ||
		recommend.isPending;

	async function performCreate(request: {
		mode: ProjectCreateMode;
		template?: string;
		templateUrl?: string;
	}): Promise<void> {
		const spec = buildSpec(specKind, specText, specPath);
		try {
			const result = await createProject.mutateAsync({
				mode: request.mode,
				name,
				root,
				stopBeforeImplementation,
				...(request.template ? { template: request.template } : {}),
				...(request.templateUrl ? { templateUrl: request.templateUrl } : {}),
				...(trimmedDescription ? { description: trimmedDescription } : {}),
				...(spec ? { spec } : {}),
				...(launchTarget.backend ? { backend: launchTarget.backend } : {}),
				...(launchTarget.model ? { model: launchTarget.model } : {}),
				...(launchTarget.reasoningEffort
					? { reasoningEffort: launchTarget.reasoningEffort }
					: {}),
			});
			const outcome = result.runId
				? `, run ${result.runId}`
				: result.intakeSessionId
					? `, intake ${result.intakeSessionId}`
					: '';
			toast.success(
				result.stopBeforeImplementation
					? 'Blueprint creation started'
					: 'Project build started',
				{ description: `${result.path}${outcome}` },
			);
			onClose();
			void navigate(`/projects/${encodeURIComponent(result.projectId)}?tab=overview`);
		} catch (error) {
			toast.error('Could not create project', {
				description: error instanceof Error ? error.message : 'Unknown error.',
			});
		}
	}

	async function askAdvisor(): Promise<void> {
		const spec = buildSpec(specKind, specText, specPath);
		if (!spec) return;
		try {
			const result = await recommend.mutateAsync({ name, root, spec });
			setRecommendation(result);
		} catch (error) {
			toast.error('Could not generate recommendation', {
				description: error instanceof Error ? error.message : 'Unknown error.',
			});
		}
	}

	function submit(): void {
		if (lane === 'github') {
			void performCreate({ mode: 'fresh', templateUrl: github.trimmedUrl });
		} else if (lane === 'template' && selectedTemplate) {
			void performCreate({ mode: 'fresh', template: selectedTemplate.name });
		} else {
			void performCreate({ mode: 'fresh' });
		}
	}

	return (
		<div className="space-y-4">
			{/* One grid for the whole lane. The source field (Template or GitHub repository) takes
			    the first track on a row of its own, and Name starts the next row, so every control
			    shares Name's right edge: above the grid, the Template select ran the full card width
			    (about 1250px at 2250) over a 620px Name, and the GitHub field pushed Name into the
			    second track (remediation-20261105-intake-from-template-design-sweep-p2). */}
			<div className="grid gap-3 sm:grid-cols-2">
				{lane === 'template' ? (
					<ProjectTemplatePicker
						onChange={setTemplateName}
						selectedTemplate={selectedTemplate}
						templateName={templateName}
						templates={templates}
					/>
				) : null}
				{lane === 'github' ? <GithubRepoField source={github} /> : null}
				<FieldRow className="sm:col-start-1" error={nameError} label="Name" required>
					<Input
						onChange={(event) => github.editName(event.target.value)}
						placeholder="my-new-app"
						value={name}
					/>
				</FieldRow>
				<FieldRow label="Root">
					<select
						className={selectClass}
						onChange={(event) => setRoot(event.target.value)}
						value={root}>
						{roots.length === 0 ? (
							<option value="">No application roots configured</option>
						) : null}
						{roots.map((option) => (
							<option key={option} value={option}>
								{option}
							</option>
						))}
					</select>
				</FieldRow>

				{/* Description shares the first grid track with Name so their right edges stay aligned
				    at the narrow desktop step instead of using two unrelated maximum widths. */}
				<FieldRow
					error={
						descriptionMissing && descriptionTouched
							? `The ${selectedTemplate?.name ?? 'selected'} template requires a description.`
							: null
					}
					hint={requiresDescription ? 'Required by the selected template.' : undefined}
					label="Description"
					required={requiresDescription}>
					<Input
						maxLength={500}
						onBlur={() => setDescriptionTouched(true)}
						onChange={(event) => setDescription(event.target.value)}
						placeholder="What this application is for"
						value={description}
					/>
				</FieldRow>
			</div>

			<ProjectSpecField
				lane={lane}
				pathError={specPathError(roots, specPath)}
				setSpecKind={setSpecKind}
				setSpecPath={setSpecPath}
				setSpecText={setSpecText}
				specKind={specKind}
				specPath={specPath}
				specText={specText}
			/>

			<BlueprintOnlyToggle
				checked={stopBeforeImplementation}
				onChange={setStopBeforeImplementation}
			/>

			{lane === 'fresh' && recommendation ? (
				<ProjectAdvisorRecommendation
					createPending={createProject.isPending}
					onCancel={() => setRecommendation(null)}
					onCreate={(selectedMode) => void performCreate({ mode: selectedMode })}
					onIngest={onSwitchToIngest}
					recommendation={recommendation}
					trimmedDescription={trimmedDescription}
				/>
			) : null}

			<ProjectCreateActions
				advisorDisabled={advisorDisabled}
				advisorNeedsSpec={advisorNeedsSpec}
				advisorPending={recommend.isPending}
				createDisabled={createDisabled}
				createLabel={
					createProject.isPending
						? 'Creating…'
						: lane === 'github'
							? 'Create from GitHub'
							: lane === 'template'
								? `Create ${selectedTemplate?.name ?? 'from template'}`
								: 'Create Fresh'
				}
				createMissing={missing}
				createPending={createProject.isPending}
				launchTarget={launchTarget}
				onAskAdvisor={() => void askAdvisor()}
				onClose={onClose}
				onLaunchTargetChange={setLaunchTarget}
				onSubmit={submit}
				showAdvisor={lane === 'fresh'}
			/>
		</div>
	);
}
