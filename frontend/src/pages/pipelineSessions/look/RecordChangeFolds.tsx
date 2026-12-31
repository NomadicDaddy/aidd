import type { FieldChange, RecordChange } from 'aidd-shared/runs/look-types';

import { changedPart } from '../../../lib/changedPart.ts';
import { cn } from '../../../lib/cn.ts';
import { humanizeEnum } from '../../../lib/formatters.ts';
import { toneSurface, toneText } from '../../../lib/tones.ts';
import { LookFold } from './LookFold.tsx';

const KIND_NOTE = { changed: undefined, new: 'New', removed: 'Removed' } as const;

function Side({
	changed,
	end,
	label,
	start,
	tone,
}: {
	changed: string;
	end: string;
	label: string;
	start: string;
	tone: 'emerald' | 'red';
}) {
	const Mark = tone === 'red' ? 'del' : 'ins';
	const empty = start === '' && changed === '' && end === '';
	return (
		<div className="min-w-0">
			<dt className="text-xs font-medium text-muted-foreground">{label}</dt>
			<dd className="mt-1 rounded-md bg-muted p-2.5 leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap">
				{empty ? <span className="text-muted-foreground">Nothing</span> : start}
				{changed === '' ? null : (
					<Mark className={cn('rounded-xs', toneSurface[tone], toneText[tone])}>
						{changed}
					</Mark>
				)}
				{end}
			</dd>
		</div>
	);
}

function FieldTexts({ change }: { change: FieldChange }) {
	const { after, before, end, start } = changedPart(change.before, change.after);
	return (
		<div>
			<h4 className="font-semibold text-foreground">{humanizeEnum(change.field)}</h4>
			<dl className="mt-1 grid grid-cols-1 gap-2 @min-[40rem]:grid-cols-2">
				<Side changed={before} end={end} label="Before" start={start} tone="red" />
				<Side changed={after} end={end} label="Now" start={start} tone="emerald" />
			</dl>
		</div>
	);
}

/** One fold for each task: why it was changed, and its old and new texts. */
export function RecordChangeFolds({
	changes,
	why,
}: {
	changes: readonly RecordChange[];
	/** The agent's reason, by the record's id. */
	why: ReadonlyMap<string, string>;
}) {
	return (
		<div className="@container mt-3">
			{changes.map(({ fields, kind, record, title }) => (
				<LookFold key={record} note={KIND_NOTE[kind]} title={title}>
					{why.has(record) ? <p className="max-w-[75ch]">{why.get(record)}</p> : null}
					{fields.map((change) => (
						<FieldTexts change={change} key={change.field} />
					))}
				</LookFold>
			))}
		</div>
	);
}
