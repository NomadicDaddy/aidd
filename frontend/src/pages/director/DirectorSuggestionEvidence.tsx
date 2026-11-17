import { useId, useState } from 'react';

import { DisclosureMarker } from '../../components/shared/DisclosureMarker.tsx';
import { OverflowScroller } from '../../components/shared/OverflowScroller.tsx';
import { Button } from '../../components/ui/button.tsx';
import { formatDate, humanizeEnum } from '../../lib/formatters.ts';
import { microLabelClass, monoEditorMeasureClass } from '../../lib/typography.ts';

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function parseEvidence(evidence: string): unknown {
	try {
		return JSON.parse(evidence) as unknown;
	} catch {
		return evidence;
	}
}

/** `requiredMissing` and `required_missing` both read "Required missing". */
function keyLabel(key: string): string {
	return humanizeEnum(key.replace(/([a-z0-9])([A-Z])/g, '$1 $2'));
}

/** A list of names (missingRequired, missingRecommended), which reads as a list, not as JSON. */
function isNameList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** A string value, with an ISO instant shown as a date. */
function displayText(value: string): string {
	return ISO_INSTANT.test(value) ? formatDate(value) : value;
}

function displayValue(value: unknown): string {
	if (typeof value === 'string') return displayText(value);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (value === null) return '—';
	if (isNameList(value)) return value.length > 0 ? value.join(', ') : '—';
	return JSON.stringify(value);
}

/** The evidence's labelled values, when it is a JSON object. */
function evidenceEntries(parsed: unknown): [string, unknown][] {
	return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
		? Object.entries(parsed)
		: [];
}

/** The evidence as the raw toggle shows it. */
function prettyEvidence(parsed: unknown): string {
	return typeof parsed === 'string' ? parsed : (JSON.stringify(parsed, null, 2) ?? '');
}

function EvidenceList({ entries }: { entries: [string, unknown][] }) {
	return (
		<dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
			{entries.map(([key, value]) => (
				<div className="contents" key={key}>
					<dt className={`${microLabelClass} pt-0.5 text-muted-foreground`}>
						{keyLabel(key)}
					</dt>
					<dd className="min-w-0 font-mono text-xs break-all text-foreground tabular-nums">
						{displayValue(value)}
					</dd>
				</div>
			))}
		</dl>
	);
}

// Changed by decision: remediation-20261105-director-design-sweep-p2.
// Evidence was a 20-line pretty-printed JSON dump above the Preview / Launch / Dismiss bar, which
// pushed the bar below the fold at 2250, 1920 and 1440. The row now puts the actions first, and
// evidence reads as labelled values (ISO instants through formatDate); the raw JSON stays one
// toggle away for anyone who needs the exact payload.
export function DirectorSuggestionEvidence({ evidence }: { evidence: string }) {
	const [rawOpen, setRawOpen] = useState(false);
	const rawId = useId();
	const parsed = parseEvidence(evidence);
	const entries = evidenceEntries(parsed);
	const pretty = prettyEvidence(parsed);

	return (
		<section>
			<h4 className={`${microLabelClass} text-muted-foreground`}>Evidence</h4>
			{entries.length > 0 ? <EvidenceList entries={entries} /> : null}
			<Button
				aria-controls={rawId}
				aria-expanded={rawOpen}
				className="mt-2"
				onClick={() => setRawOpen((open) => !open)}
				size="compact"
				variant="ghost">
				<DisclosureMarker open={rawOpen} />
				Raw evidence
			</Button>
			{rawOpen ? (
				<OverflowScroller
					ariaLabel="Raw suggestion evidence"
					className={`mt-1 ${monoEditorMeasureClass}`}
					id={rawId}
					scrollerClassName="rounded-md border border-border bg-card"
					surface="card">
					<pre className="w-max min-w-full p-3 font-mono text-xs text-foreground">
						<code>{pretty}</code>
					</pre>
				</OverflowScroller>
			) : null}
		</section>
	);
}
