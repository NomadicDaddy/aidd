import type { ReactNode } from 'react';

import { cn } from '../../lib/cn.ts';
import { touchTargetTextClass } from '../../lib/touchTarget.ts';
import { definitionTermClass } from '../../lib/typography.ts';

interface RenderedDefinition {
	definition: ReactNode;
	id: string | undefined;
	term: ReactNode;
	termLabel: string;
}

// Changed by decision: remediation-20261105-docs-glossary-design-sweep-p2.
// The term track was a fixed 12rem holding one or two short words, so 130-150px sat empty beside
// each term while the definition wrapped to four lines in what was left. The track is now as wide
// as the longest term, capped at 10rem, and every entry is a subgrid row so all terms share that
// one track and stay aligned. The list stays its own container, as before, so a shrink-to-fit host
// such as a chat bubble still takes its width from the paragraphs around it (Morticia on
// e1cb71c2): the two tracks are always declared on the list, every row spans both, and only rows
// in a container 36rem or wider become subgrid rows that use them. Narrower, a row stacks.
export function MarkdownDefinitionList({ entries }: { entries: RenderedDefinition[] }) {
	return (
		<dl className="@container/definitions grid grid-cols-[fit-content(10rem)_minmax(0,1fr)] gap-x-5 gap-y-4 pt-2 pb-4">
			{entries.map(({ definition, id, term, termLabel }, index) => (
				<div
					className="col-span-2 grid gap-1 @min-[36rem]/definitions:grid-cols-subgrid"
					key={id ?? index}>
					<dt
						aria-label={termLabel}
						className={cn(
							id !== undefined && 'group scroll-mt-20',
							definitionTermClass,
						)}
						id={id}>
						{term}
						{id !== undefined ? (
							<>
								{' '}
								<a
									aria-label={`Link to term ${termLabel}`}
									className={cn(
										touchTargetTextClass,
										'text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-accent focus-visible:opacity-100',
									)}
									href={`#${id}`}>
									#
								</a>
							</>
						) : null}
					</dt>
					<dd className="text-foreground">{definition}</dd>
				</div>
			))}
		</dl>
	);
}
