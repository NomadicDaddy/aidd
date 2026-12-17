import { useId } from 'react';
import { Link } from 'react-router';

import type { RecipeDefinition } from '../../api/types.ts';

import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { toneText } from '../../lib/tones.ts';
import { holdBlocksSchedule, SCHEDULE_HELD_NOTE } from './recipe-launch.ts';

/**
 * Schedule, which is off while the person's tick asks for a hold that a schedule would drop. When the
 * recipe requires the hold, every scheduled session holds too, so it stays on.
 */
export function RecipeScheduleAction({
	hold,
	recipe,
}: {
	hold: boolean;
	recipe: RecipeDefinition;
}) {
	const noteId = useId();
	if (!holdBlocksSchedule(hold, recipe))
		return (
			<Link
				className={buttonClassName('secondary')}
				to={`/scheduled?type=recipe&id=${encodeURIComponent(recipe.id)}`}>
				Schedule
			</Link>
		);
	return (
		<div className="grid gap-2">
			<Button aria-describedby={noteId} disabled variant="secondary">
				Schedule
			</Button>
			<p className={`max-w-xs text-xs ${toneText.amber}`} id={noteId}>
				{SCHEDULE_HELD_NOTE}
			</p>
		</div>
	);
}
