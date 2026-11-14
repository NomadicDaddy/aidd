import { default as ShieldCheck } from 'lucide-react/dist/esm/icons/shield-check';

import { Button } from '../../../components/ui/button.tsx';
import { toneText } from '../../../lib/tones.ts';

/**
 * The approved-findings count and its "Work approved findings" action.
 *
 * It rides in the table card's launch-target strip, beside the run context the button acts on,
 * rather than as its own card between the toolbar and the table: there it was a whole card and a
 * gap of fixed chrome above a viewport-fill scrollport (about 70px), and it ran past the 104rem
 * column the toolbar and table share, leaving the button ~300px right of the Actions column at
 * 2250x1309. FeaturesTab still renders it in a capped card when filters hide the table.
 */
export function AuditFindingsWork({
	count,
	disabled,
	onWork,
	source,
}: {
	count: number;
	disabled: boolean;
	onWork: () => void;
	source: null | string | undefined;
}) {
	return (
		<>
			<ShieldCheck className={`h-4 w-4 ${toneText.amber}`} />
			<span className="text-sm text-muted-foreground">
				{count} approved audit finding{count === 1 ? '' : 's'}
				{source ? ` from ${source}` : ''} ready to work
			</span>
			<Button
				disabled={disabled}
				onClick={onWork}
				title={
					source
						? `Launch a coding sweep over approved ${source} findings`
						: 'Launch a coding sweep over all approved audit findings'
				}>
				<ShieldCheck className="h-4 w-4" />
				Work approved findings
			</Button>
		</>
	);
}
