import type { SkillExecutionIntent } from 'aidd-shared/skill-execution-intent';

import { default as Play } from 'lucide-react/dist/esm/icons/play';

import type { ProjectNameSummary } from '../../api/types.ts';
import type { LaunchTargetValue } from '../../api/types/launchDefaults.ts';

import { LaunchTargetControl } from '../../components/shared/LaunchTargetControl.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';
import { FieldRow } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { cn } from '../../lib/cn.ts';
import { selectClass } from '../../lib/formStyles.ts';
import { toneText } from '../../lib/tones.ts';

interface LaunchFormProps {
	args: string;
	className?: string;
	executionIntent: SkillExecutionIntent;
	launchLabel: string;
	launchPending: boolean;
	launchTarget: LaunchTargetValue;
	onExecutionIntentChange: (value: SkillExecutionIntent) => void;
	onLaunch: () => void;
	onLaunchTargetChange: (value: LaunchTargetValue) => void;
	projectDir: string;
	projects: ProjectNameSummary[];
	setArgs: (value: string) => void;
	setProjectDir: (value: string) => void;
}

export function LaunchForm({
	args,
	className,
	executionIntent,
	launchLabel,
	launchPending,
	launchTarget,
	onExecutionIntentChange,
	onLaunch,
	onLaunchTargetChange,
	projectDir,
	projects,
	setArgs,
	setProjectDir,
}: LaunchFormProps) {
	const projectMissing = projectDir.length === 0;
	const disabled = projectMissing || launchPending;
	return (
		<Card className={cn('@container', className)}>
			<div className="space-y-3">
				{/* The Skills page renders this form in its detail column, full width below 80rem
				    and in a launch track of 18rem to 36rem beside the SKILL.md above it. The
				    form's width therefore follows that column, not the window, so the split is a
				    container query: a viewport `lg:` breakpoint would put a project select and a
				    mode select in two columns too narrow to hold them. 32rem is the interior at
				    which each column is wide enough for its own control. */}
				<div className="grid gap-3 @min-[32rem]:grid-cols-2">
					{/* Required, not invalid. This select was painted `aria-invalid` on first
					    paint of a form nobody had touched — the operator had done nothing wrong,
					    and a screen reader was told the control held a bad value before it held
					    any value at all. The state being described is "this one is needed",
					    which is what `required` says. */}
					<FieldRow
						hint={
							projectMissing ? (
								<span className={toneText.amber}>
									Choose a project to enable launch.
								</span>
							) : undefined
						}
						label="Project"
						required>
						<select
							className={`${selectClass} w-full`}
							onChange={(event) => setProjectDir(event.target.value)}
							value={projectDir}>
							<option value="">Select project</option>
							{projects.map((project) => (
								<option key={project.path} value={project.path}>
									{project.name}
								</option>
							))}
						</select>
					</FieldRow>
					<FieldRow label="Arguments">
						<Input
							onChange={(event) => setArgs(event.target.value)}
							placeholder="Passed as $ARGUMENTS"
							value={args}
						/>
					</FieldRow>
				</div>
				<div className="rounded-md border border-accent/30 bg-accent-muted/60 p-3 text-sm">
					<p className="font-medium text-foreground">
						Skills run as autonomous directives, not aidd audits.
					</p>
					<FieldRow
						className="mt-3"
						hint={
							executionIntent === 'review-only'
								? 'The directive forbids repository, metadata, changelog, and git mutations.'
								: 'The directive may execute commands, edit project files and metadata, and create commits when needed.'
						}
						label="Execution intent">
						<select
							className={`${selectClass} w-full`}
							onChange={(event) =>
								onExecutionIntentChange(event.target.value as SkillExecutionIntent)
							}
							value={executionIntent}>
							<option value="review-only">Review only</option>
							<option value="apply-changes">Apply changes</option>
						</select>
					</FieldRow>
				</div>
				<LaunchTargetControl
					mode="directive"
					onChange={onLaunchTargetChange}
					projectDir={projectDir}
					size="default"
					value={launchTarget}
				/>
				{/* The Run row pins to the bottom of whatever scrolls the form, so the one action the
				    form exists for stays visible while the fields and the definition scroll behind it.
				    Below the Skills page's 80rem split the details card stacks above this form, and at
				    1440x900 Run sat below the fold in the detail region's own scrollport with nothing
				    on screen saying it existed (remediation-20261105-skills-design-sweep-p2). Sticky,
				    not a reorder: the DOM, focus and reading order stay details, then form. */}
				<div className="sticky bottom-0 bg-card py-2">
					<Button disabled={disabled} onClick={onLaunch} variant="primary">
						<Play className="h-4 w-4" />
						{launchLabel}
					</Button>
				</div>
			</div>
		</Card>
	);
}
