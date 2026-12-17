import { FieldCheckbox } from '../ui/field.tsx';

interface HoldForReviewFieldProps {
	checked: boolean;
	className?: string;
	onChange: (hold: boolean) => void;
	/** The recipe itself requires the hold, so it shows as on and can't be turned off. */
	required?: boolean;
}

/** The launch option that keeps a run's or a recipe session's commits on a branch for review. */
export function HoldForReviewField({
	checked,
	className,
	onChange,
	required = false,
}: HoldForReviewFieldProps) {
	return (
		<FieldCheckbox
			checked={checked || required}
			className={className}
			description={
				required
					? 'This recipe always keeps its work on its own branch until someone lands it with aidd land.'
					: 'Keep the work on its own branch instead of merging it. It stays there until someone lands it with aidd land.'
			}
			disabled={required}
			label="Hold for review"
			onChange={(event) => onChange(event.target.checked)}
		/>
	);
}
