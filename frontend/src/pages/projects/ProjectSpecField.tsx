import type { IntakeLane } from './projectIntakeTypes.ts';
import type { SpecKind } from './projectNewPanelUtils.ts';

import { FieldRow } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { SegmentedControl } from '../../components/ui/segmented-control.tsx';
import { textareaClass } from '../../lib/formStyles.ts';
import { machineTextProps } from '../../lib/machineText.ts';

// The optional project spec source (none / pasted text / file path), shared by the create lane.
export function ProjectSpecField({
	lane,
	pathError,
	setSpecKind,
	setSpecPath,
	setSpecText,
	specKind,
	specPath,
	specText,
}: {
	lane: Exclude<IntakeLane, 'ingest'>;
	/** Why the typed spec file path is refused (specPathError); shown only for File path. */
	pathError: null | string;
	setSpecKind: (kind: SpecKind) => void;
	setSpecPath: (value: string) => void;
	setSpecText: (value: string) => void;
	specKind: SpecKind;
	specPath: string;
	specText: string;
}) {
	const hint =
		lane === 'fresh'
			? 'Add a spec, then Choose for me recommends Create Fresh, From Template, or Ingest Existing.'
			: lane === 'github'
				? 'Add a spec to guide metadata-only intake after the GitHub template is cloned.'
				: 'Add a spec to guide the initial run after the registered template is scaffolded.';
	return (
		<FieldRow group hint={hint} label="Spec">
			<SegmentedControl<SpecKind>
				ariaLabel="Project spec source"
				onChange={setSpecKind}
				options={[
					{ label: 'None', value: 'none' },
					{ label: 'Paste text', value: 'text' },
					{ label: 'File path', value: 'path' },
				]}
				size="default"
				value={specKind}
			/>
			{specKind === 'text' ? (
				<textarea
					className={`${textareaClass} min-h-36`}
					onChange={(event) => setSpecText(event.target.value)}
					placeholder="Describe what this project should be…"
					value={specText}
				/>
			) : null}
			{/* Its own FieldRow, so the refusal reaches the textbox itself (aria-invalid and the
			    message in its aria-describedby), not only the group around the mode switch (Roger #62627). */}
			{specKind === 'path' ? (
				<FieldRow error={pathError} label="Spec file path" labelHidden>
					<Input
						{...machineTextProps}
						onChange={(event) => setSpecPath(event.target.value)}
						placeholder="/path/to/spec.md"
						value={specPath}
					/>
				</FieldRow>
			) : null}
		</FieldRow>
	);
}
