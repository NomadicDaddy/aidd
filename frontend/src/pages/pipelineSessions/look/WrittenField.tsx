import { useId } from 'react';

import { cn } from '../../../lib/cn.ts';
import { textareaClass } from '../../../lib/formStyles.ts';
import { showFocusedField } from '../../../lib/showFocusedField.ts';

/** Where a person writes at a point or answers a question. */
export function WrittenField({
	focused,
	label,
	onText,
	text,
}: {
	/** True when a press just opened it; a reload brings it back without taking the cursor. */
	focused: boolean;
	label: string;
	onText: (text: string) => void;
	text: string;
}) {
	const id = useId();
	return (
		<div className="mt-3">
			<label className="mb-1 block text-sm font-semibold text-foreground" htmlFor={id}>
				{label}
			</label>
			<textarea
				autoFocus={focused}
				className={cn(textareaClass, 'max-w-none')}
				id={id}
				onChange={(event) => onText(event.target.value)}
				onFocus={(event) => {
					const { currentTarget: field } = event;
					field.setSelectionRange(field.value.length, field.value.length);
					showFocusedField(event);
				}}
				value={text}
			/>
		</div>
	);
}
