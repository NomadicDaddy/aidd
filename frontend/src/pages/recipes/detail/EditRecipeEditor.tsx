import type { ReactNode } from 'react';

import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';

import { PageHeader } from '../../../components/shared/PageHeader.tsx';
import { PageRail } from '../../../components/shared/PageRail.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { pageRailByContentType } from '../../../lib/contentRails.ts';
import {
	RecipeEditorActionBar,
	RecipeEditorParameters,
	RecipeEditorSteps,
} from './RecipeEditMode.tsx';
import { useRecipeEditor } from './recipeEditorContext.ts';
import { RecipeDescriptionField, RecipeMetadataCard } from './RecipeMetadataCard.tsx';
import { draftNameBlocker, draftStepsBlocker } from './useRecipeDraft.ts';

const PAGE_RAIL = pageRailByContentType.workflow;

/**
 * The editor for a saved recipe. It keeps the overview's identity in the header, so opening the
 * editor does not look like leaving the recipe, and carries Reload in the action bar.
 *
 * `nameField` is the one part that differs between a custom recipe and a system one, whose name is
 * reserved: the page passes `RecipeNameField` or `LockedRecipeNameField`.
 */
export function EditRecipeEditor({
	id,
	nameField,
	onReload,
}: {
	id: string;
	nameField: ReactNode;
	onReload: () => void;
}) {
	const { state } = useRecipeEditor();
	// A system recipe's name is reserved and never empty, so the name check never fires for one.
	const blockReason = draftNameBlocker(state.name) ?? draftStepsBlocker(state);

	return (
		// `page-reveal` staggers the rail's direct children, so the header, the action bar and the
		// cards sit straight inside it. `@container` on the same element: the cards measure the
		// content column, and a card cannot query containment it declares on itself.
		<PageRail className="page-reveal @container space-y-5" rail={PAGE_RAIL}>
			{/* Each fact once above the fold: the header names the recipe (no description, which the
			    Description field below is the live copy of), the action bar holds only its actions,
			    and the policy badges live on the Steps card they describe. Stacked three times, they
			    pushed the first step's fields to the bottom edge at 1440x900
			    (remediation-20261105-recipe-edit-design-sweep-p2). */}
			<PageHeader
				breadcrumb={{ label: 'Recipes', to: '/recipes' }}
				helpSlug="recipes"
				identifier={id}
				title={state.name || id}
			/>
			<RecipeEditorActionBar
				blockReason={blockReason}
				pendingLabel="Saving…"
				saveLabel="Save">
				{/* Secondary, not ghost: a borderless Reload beside the policy badges read as one more
				    badge, not a command that can replace the draft. Cancel and Save stay in the shared
				    sticky EditorActionBar every editor wears (shared-ui-primitives-pass), not in
				    PageHeader as the record proposed: the strip's dirty state and block reason are
				    why it exists (remediation-20261105-recipe-edit-design-sweep-p2 clause 2). */}
				<Button onClick={onReload} size="compact" variant="secondary">
					<RefreshCw className="h-4 w-4" />
					Reload
				</Button>
			</RecipeEditorActionBar>
			<RecipeMetadataCard columns={2}>
				{nameField}
				<RecipeDescriptionField />
			</RecipeMetadataCard>
			<RecipeEditorParameters />
			<RecipeEditorSteps />
		</PageRail>
	);
}
