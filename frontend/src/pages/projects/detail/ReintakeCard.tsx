import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';

import type { ProjectDetail } from '../../../api/types.ts';
import type { LaunchTargetValue } from '../../../api/types/launchDefaults.ts';

import { LaunchTargetControl } from '../../../components/shared/LaunchTargetControl.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { Card, CardHeader } from '../../../components/ui/card.tsx';
import { useRecipes } from '../../../hooks/useRecipes.ts';
import { toneText } from '../../../lib/tones.ts';
import { REINTAKE_CARD_ID, revealFragmentTarget } from './projectDetailNavigation.ts';

export function ReintakeCard({ project }: { project: ProjectDetail }) {
	const navigate = useNavigate();
	const { hash } = useLocation();
	const recipes = useRecipes();
	const [launchTarget, setLaunchTarget] = useState<LaunchTargetValue>({});
	const cardRef = useRef<HTMLElement>(null);

	// The maturity overview's "Re-run intake" step sends a project here by fragment, launching
	// nothing; the card brings itself into view and takes focus so the person, by pointer or
	// keyboard, lands on what it will do before anything starts.
	useEffect(() => {
		if (hash === `#${REINTAKE_CARD_ID}`) revealFragmentTarget(cardRef.current);
	}, [hash]);

	function handleReintake(): void {
		recipes.launchRecipe.mutate(
			{ id: 'project-reintake', launchTarget, parameters: {}, projectDir: project.path },
			{
				onError: (error) =>
					toast.error('Could not start re-intake', {
						description: error instanceof Error ? error.message : 'Unknown error.',
					}),
				onSuccess: (session) => {
					toast.success('Re-intake started');
					void navigate(`/pipeline-sessions/${session.id}`);
				},
			},
		);
	}

	return (
		<section
			aria-label="Re-run intake"
			className="scroll-mt-4"
			id={REINTAKE_CARD_ID}
			ref={cardRef}
			tabIndex={-1}>
			<Card>
				{/* The canonical card header, and a real <code> element: the description was
				    spelling the path with markdown backticks into a plain <p>, which printed the
				    backticks. */}
				<CardHeader
					description={
						<>
							Repair and refresh <code className="font-mono">.aidd</code> metadata by
							re-running intake. Application code stays unchanged. Existing backlog
							and in-progress features return to approval before coding can resume.
						</>
					}
					headingLevel={3}
					icon={<RefreshCw className={`h-4 w-4 ${toneText.teal}`} />}
					title="Re-run intake"
				/>
				<div className="flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap sm:items-center">
					<Button
						disabled={recipes.launchRecipe.isPending}
						onClick={handleReintake}
						variant="secondary">
						<RefreshCw className="h-4 w-4" />
						{recipes.launchRecipe.isPending ? 'Starting' : 'Re-run intake'}
					</Button>
					<LaunchTargetControl
						label="Launch target"
						onChange={setLaunchTarget}
						projectDir={project.path}
						size="default"
						value={launchTarget}
					/>
				</div>
			</Card>
		</section>
	);
}
