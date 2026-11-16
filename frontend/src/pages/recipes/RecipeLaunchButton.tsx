import { default as Send } from 'lucide-react/dist/esm/icons/send';

import type { RecipeDefinition } from '../../api/types.ts';

import { Button } from '../../components/ui/button.tsx';
import { launchHint } from './recipe-launch.ts';

export interface RecipeLaunchProps {
	activeRecipeId?: null | string;
	launchDisabled: boolean;
	launchHintId?: string;
	launchPanelId?: string;
	launchPending: boolean;
	onLaunch: (recipe: RecipeDefinition, trigger: HTMLButtonElement) => void;
}

export function RecipeLaunchButton({
	activeRecipeId,
	launchDisabled,
	launchHintId,
	launchPanelId,
	launchPending,
	onLaunch,
	recipe,
	size = 'default',
}: { recipe: RecipeDefinition; size?: 'compact' | 'default' } & RecipeLaunchProps) {
	return (
		// Secondary: this is the same action repeated once per catalog row, which button.tsx gives
		// to `secondary` ("never repeated down a list" is primary's rule). As primary, the landing
		// state showed 34 hollowed blocked plates and, with a project chosen, 34 teal plates competing
		// with New Recipe. The one teal Launch is the quick-launch dialog's own commit
		// (RecipeLaunchForm). Phillip #54002 on #53804; recipes-catalog-and-editor-polish clause 10.
		<Button
			aria-controls={launchPanelId}
			aria-describedby={launchDisabled ? launchHintId : undefined}
			aria-expanded={launchPanelId ? activeRecipeId === recipe.id : undefined}
			aria-label={`Launch ${recipe.name}`}
			disabled={launchDisabled || launchPending}
			onClick={(event) => onLaunch(recipe, event.currentTarget)}
			size={size}
			title={launchDisabled ? launchHint : undefined}
			variant="secondary">
			<Send className="h-4 w-4" />
			Launch
		</Button>
	);
}
