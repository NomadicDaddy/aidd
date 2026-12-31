import type { ReactNode } from 'react';

import type { Tone } from '../../../lib/tones.ts';

import { cn } from '../../../lib/cn.ts';
import { toneEdge } from '../../../lib/tones.ts';

/** A neutral card whose left edge says what kind of thing it is. */
export function EdgeCard({
	children,
	className,
	label,
	tone,
}: {
	children: ReactNode;
	className?: string;
	/** The id of its heading. */
	label?: string;
	tone: Tone;
}) {
	return (
		<section
			aria-labelledby={label}
			className={cn(
				'rounded-xl border border-l-4 border-border bg-card p-4 sm:p-5',
				toneEdge[tone],
				className,
			)}>
			{children}
		</section>
	);
}

/** One thing to know before the points: a sentence, and what it means. */
export function LookNote({
	children,
	title,
	tone,
}: {
	children: ReactNode;
	title: string;
	tone: Tone;
}) {
	return (
		<EdgeCard tone={tone}>
			<p className="font-semibold text-foreground">{title}</p>
			<div className="mt-1 max-w-[75ch] text-sm leading-6 text-muted-foreground">
				{children}
			</div>
		</EdgeCard>
	);
}
