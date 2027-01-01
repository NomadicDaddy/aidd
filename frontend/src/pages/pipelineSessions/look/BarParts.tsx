import type { ComponentProps, ReactNode } from 'react';

import type { SendBackRequest, SessionSending } from '../../../api/types.ts';
import type { LandBarStand } from '../../../lib/landing.ts';

import { Button } from '../../../components/ui/button.tsx';

/** Sending points back as the page around the bar carries it out. */
export interface Sending {
	/** The answer never came. */
	failed: boolean;
	pending: boolean;
	result: SessionSending | undefined;
	send: (request: SendBackRequest) => void;
}

function sendLabel(
	{ failed, pending, result }: Sending,
	{ question, toSend: count }: LandBarStand,
): string {
	if (pending) return 'Sending…';
	if (failed || result?.refusal) return 'Try again';
	if (question) return 'Send answer';
	return `Send ${count} ${count === 1 ? 'point' : 'points'} back`;
}

/** The bar's main action. */
export function BarButton(
	props: Pick<ComponentProps<typeof Button>, 'children' | 'disabled' | 'onClick' | 'variant'>,
) {
	return <Button {...props} aria-describedby="land-bar-note" className="shrink-0" size="touch" />;
}

/** Sends the points, or the answer. */
export function SendButton({
	bar,
	onSend,
	sending,
}: {
	bar: LandBarStand;
	onSend: () => void;
	sending: Sending;
}) {
	return (
		<BarButton
			disabled={bar.blocked !== undefined || sending.pending}
			onClick={onSend}
			variant="primary">
			{sendLabel(sending, bar)}
		</BarButton>
	);
}

/** How far the person has come. */
export function BarLine({
	bar: { blocked, line },
	kept,
}: {
	bar: LandBarStand;
	/** False when this browser's storage refuses the answers. */
	kept: boolean;
}) {
	const saved = kept
		? 'Saved in this browser'
		: 'This browser can’t save your answers. They are lost when you close the page.';
	return (
		<p className="min-w-0 flex-1 text-sm" role="status">
			<span className="font-semibold break-words text-foreground">{line}</span>
			<span className="block text-muted-foreground" id="land-bar-note">
				{blocked ?? saved}
			</span>
		</p>
	);
}

/** Stays at the bottom of the page. */
export function BarFrame({ children }: { children: ReactNode }) {
	return (
		<div
			className="sticky bottom-2 z-20 rounded-xl border border-control-border bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
			data-look-bar="true">
			{children}
		</div>
	);
}
