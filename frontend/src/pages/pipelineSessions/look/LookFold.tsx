import { type ReactNode, useId, useState } from 'react';

import { DisclosureMarker } from '../../../components/shared/DisclosureMarker.tsx';

/** A closed part of the page. What it holds is only built, and its files only read, once open. */
export function LookFold({
	children,
	note,
	title,
}: {
	children: ReactNode;
	/** What one learns without opening it. */
	note?: string | undefined;
	title: string;
}) {
	const [open, setOpen] = useState(false);
	const bodyId = useId();
	return (
		<div className="border-t border-border last:border-b">
			<button
				aria-controls={open ? bodyId : undefined}
				aria-expanded={open}
				className="flex min-h-11 w-full flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-sm py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/80"
				onClick={() => setOpen(!open)}
				type="button">
				<DisclosureMarker open={open} />
				<span className="min-w-0 flex-1 font-semibold break-words text-foreground">
					{title}
				</span>
				{note === undefined ? null : (
					<span className="min-w-0 text-sm break-words text-muted-foreground max-sm:basis-full max-sm:pl-6">
						{note}
					</span>
				)}
			</button>
			{open ? (
				<div className="space-y-3 pt-1 pb-4 pl-6 text-sm" id={bodyId}>
					{children}
				</div>
			) : null}
		</div>
	);
}

/** Lines of plain text; nothing in them is read as markup. */
export function PlainList({ items }: { items: readonly string[] }) {
	return (
		<ul className="max-w-[75ch] list-disc space-y-1.5 pl-5 leading-6">
			{items.map((item, at) => (
				<li className="break-words" key={`${at}:${item}`}>
					{item}
				</li>
			))}
		</ul>
	);
}
