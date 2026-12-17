import type { HoldOption } from '../../api/types.ts';

import { FieldCheckbox } from '../ui/field.tsx';

interface HoldForReviewFieldProps {
	checked: boolean;
	className?: string;
	onChange: (hold: boolean) => void;
	/** What the server allows. Without it the person is free to choose, and the launch checks. */
	option?: HoldOption | undefined;
	/** What the launch starts, as the reason it can't hold names it. */
	subject?: 'recipe' | 'suggestion';
}

function holdDescription(option: HoldOption | undefined, subject: string): string {
	if (option?.unavailable !== undefined)
		return `Not available for this ${subject}: ${option.unavailable}.`;
	return option?.required === true
		? 'This recipe always keeps its work on its own branch until someone lands it with aidd land.'
		: 'Keep the work on its own branch instead of merging it. It stays there until someone lands it with aidd land.';
}

/** The launch option that keeps a run's or a recipe session's commits on a branch for review. */
export function HoldForReviewField({
	checked,
	className,
	onChange,
	option,
	subject = 'recipe',
}: HoldForReviewFieldProps) {
	const unavailable = option?.unavailable !== undefined;
	const required = option?.required === true;
	return (
		<FieldCheckbox
			checked={!unavailable && (checked || required)}
			className={className}
			description={holdDescription(option, subject)}
			disabled={unavailable || required}
			label="Hold for review"
			onChange={(event) => onChange(event.target.checked)}
		/>
	);
}
