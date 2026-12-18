import { type FormEvent, useId, useState } from 'react';

import type { MaturityWaiverKind } from '../../../api/types.ts';

import { Button } from '../../../components/ui/button.tsx';
import { Dialog, DialogPanel } from '../../../components/ui/dialog.tsx';
import { useGuardedClose } from '../../../hooks/useGuardedClose.tsx';
import { fieldLabelClass, textareaClass } from '../../../lib/formStyles.ts';
import { WAIVER_KIND_COPY } from './maturityOverviewUtils.ts';

/** The route caps a reason or decision at this length. */
const WAIVER_TEXT_MAX = 500;

interface FieldProps {
	disabled: boolean;
	kind: MaturityWaiverKind;
}

function WaiverKindField({
	disabled,
	kind,
	onChange,
}: FieldProps & { onChange: (kind: MaturityWaiverKind) => void }) {
	return (
		<fieldset className="space-y-2">
			<legend className={fieldLabelClass}>Kind</legend>
			{(Object.keys(WAIVER_KIND_COPY) as MaturityWaiverKind[]).map((value) => (
				<label className="flex items-center gap-2 text-sm max-sm:min-h-11" key={value}>
					<input
						checked={kind === value}
						disabled={disabled}
						name="waiver-kind"
						onChange={() => onChange(value)}
						type="radio"
						value={value}
					/>
					{WAIVER_KIND_COPY[value].label}
				</label>
			))}
			<p className="text-xs text-muted-foreground">{WAIVER_KIND_COPY[kind].hint}</p>
		</fieldset>
	);
}

function WaiverTextField({
	disabled,
	kind,
	onChange,
	text,
}: FieldProps & { onChange: (text: string) => void; text: string }) {
	const textId = useId();
	return (
		<label className="block space-y-2" htmlFor={textId}>
			<span className={fieldLabelClass}>{kind === 'deferred' ? 'Decision' : 'Reason'}</span>
			<textarea
				className={textareaClass}
				disabled={disabled}
				id={textId}
				maxLength={WAIVER_TEXT_MAX}
				onChange={(event) => onChange(event.target.value)}
				placeholder={WAIVER_KIND_COPY[kind].placeholder}
				required
				value={text}
			/>
		</label>
	);
}

/**
 * Asks for a waiver's kind and its reason or decision. Neither kind saves without text, so every
 * waived row can say why it was waived.
 */
export function MaturityWaiverDialog({
	isPending,
	label,
	onClose,
	onConfirm,
}: {
	isPending: boolean;
	label: string;
	onClose: () => void;
	onConfirm: (kind: MaturityWaiverKind, text: string) => void;
}) {
	const titleId = useId();
	const [kind, setKind] = useState<MaturityWaiverKind>('not_applicable');
	const [text, setText] = useState('');
	const guard = useGuardedClose({ dirty: text.trim() !== '', onClose, what: 'the waiver' });
	const blank = text.trim() === '';

	function submit(event: FormEvent<HTMLFormElement>): void {
		event.preventDefault();
		if (!blank && !isPending) onConfirm(kind, text.trim());
	}

	return (
		<>
			<Dialog
				aria-labelledby={titleId}
				initialFocus="first"
				onClose={guard.requestClose}
				open>
				<DialogPanel className="w-full max-w-md">
					<form className="space-y-4 p-5" onSubmit={submit}>
						<h2 className="text-base font-semibold text-foreground" id={titleId}>
							Waive <span className="font-mono">{label}</span>
						</h2>
						<WaiverKindField disabled={isPending} kind={kind} onChange={setKind} />
						<WaiverTextField
							disabled={isPending}
							kind={kind}
							onChange={setText}
							text={text}
						/>
						<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
							<Button disabled={isPending} onClick={onClose} variant="secondary">
								Cancel
							</Button>
							<Button disabled={blank || isPending} type="submit">
								{isPending
									? 'Saving…'
									: `Mark ${WAIVER_KIND_COPY[kind].label.toLowerCase()}`}
							</Button>
						</div>
					</form>
				</DialogPanel>
			</Dialog>
			{guard.discardDialog}
		</>
	);
}
