import { useState } from 'react';

import type {
	PipelineSessionLook,
	SendBackRequest,
	SessionLanding,
	SessionRound,
	SessionSending,
} from '../../../api/types.ts';
import type { LookAnswers } from '../../../lib/lookAnswers.ts';
import type { LookPoint } from '../../../lib/lookPoints.ts';
import type { LookState } from '../../../lib/lookState.ts';

import { Button } from '../../../components/ui/button.tsx';
import {
	landBar,
	type LandBarStand,
	landingObstacle,
	refusalText,
	unjudged,
} from '../../../lib/landing.ts';
import { toSend } from '../../../lib/sending.ts';
import { toneText } from '../../../lib/tones.ts';
import { LandDialog } from './LandDialog.tsx';
import { SendNote } from './SendNote.tsx';

/** Sending points back as the page around the bar carries it out. */
export interface Sending {
	/** The answer never came. */
	failed: boolean;
	pending: boolean;
	result: SessionSending | undefined;
	send: (request: SendBackRequest) => void;
}

/** Landing as the page around the bar carries it out. */
export interface Landing {
	/** The answer never came. */
	failed: boolean;
	/** Lands what the page shows, or closes the task once that has landed. */
	land: (look: PipelineSessionLook, onSettled?: () => void) => void;
	pending: boolean;
	result: SessionLanding | undefined;
}

interface LandBarProps {
	answers: LookAnswers;
	/** False when this browser's storage refuses the answers. */
	kept: boolean;
	landing: Landing;
	look: PipelineSessionLook;
	points: readonly LookPoint[];
	projectName: string;
	round: SessionRound | undefined;
	sending: Sending;
	state: LookState;
}

/**
 * Why the last press landed nothing, or that nobody knows yet: without an answer the landing may
 * still be running. What the notes above the points say isn't said twice.
 */
function Refusal({
	landing: { failed, result },
	look,
	projectName,
}: Pick<LandBarProps, 'landing' | 'look' | 'projectName'>) {
	if (landingObstacle(look, projectName) !== undefined) return null;
	if (failed)
		return (
			<p className={`mb-2 text-sm ${toneText.amber}`} role="alert">
				<strong>It isn’t clear yet whether this landed.</strong> aidd didn’t answer. The
				page looks again every minute. You can also press “Land it” again: the same work
				never lands twice.
			</p>
		);
	const why = result && refusalText(result, projectName);
	if (why === undefined) return null;
	return (
		<div className={`mb-2 text-sm ${toneText.red}`} role="alert">
			<p>
				<strong>Nothing landed.</strong> {why.text}
			</p>
			{why.detail ? (
				<pre
					aria-label="What aidd said"
					className="mt-1 max-h-32 overflow-auto font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring/80"
					role="region"
					tabIndex={0}>
					{why.detail}
				</pre>
			) : null}
		</div>
	);
}

function sendLabel({ failed, pending, result }: Sending, count: number): string {
	if (pending) return 'Sending…';
	if (failed || result?.refusal) return 'Try again';
	return `Send ${count} ${count === 1 ? 'point' : 'points'} back`;
}

/** One main action: the points go back while there are any, and otherwise the work can land. */
function BarAction({
	bar: { blocked, filled, offered, toSend: count },
	landing,
	onAsk,
	onSend,
	sending,
}: Pick<LandBarProps, 'landing' | 'sending'> & {
	bar: LandBarStand;
	onAsk: () => void;
	onSend: () => void;
}) {
	const shared = {
		'aria-describedby': 'land-bar-note',
		className: 'shrink-0',
		size: 'touch',
	} as const;
	const off = blocked !== undefined;
	if (count > 0) {
		return (
			<Button
				{...shared}
				disabled={off || sending.pending}
				onClick={onSend}
				variant="primary">
				{sendLabel(sending, count)}
			</Button>
		);
	}
	return offered ? (
		<Button
			{...shared}
			disabled={off || landing.pending}
			onClick={onAsk}
			variant={filled ? 'primary' : 'secondary'}>
			Land it
		</Button>
	) : null;
}

/** How far the person has come. */
function BarLine({
	bar: { blocked, line },
	kept,
}: { bar: LandBarStand } & Pick<LandBarProps, 'kept'>) {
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

/** Stays at the bottom of the page while there is something to say or to land. */
export function LandBar(props: LandBarProps) {
	const { answers, kept, landing, look, points, projectName, round, sending, state } = props;
	const [asking, setAsking] = useState(false);
	const bar = landBar(props);
	if (bar === undefined) return null;
	const send = () => sending.send({ head: look.head, ...toSend(answers, points, round) });
	const open = state.asks ? unjudged(answers, points) : 0;
	return (
		<div
			className="sticky bottom-2 z-20 rounded-xl border border-control-border bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
			data-look-bar="true">
			{bar.toSend > 0 ? (
				<SendNote {...sending} projectName={projectName} />
			) : (
				<Refusal landing={landing} look={look} projectName={projectName} />
			)}
			<div className="flex items-center gap-3">
				<BarLine bar={bar} kept={kept} />
				<BarAction
					bar={bar}
					landing={landing}
					onAsk={() => setAsking(true)}
					onSend={send}
					sending={sending}
				/>
			</div>
			<LandDialog
				left={{ of: points.length, open }}
				look={look}
				onClose={() => setAsking(false)}
				onLand={() => landing.land(look, () => setAsking(false))}
				open={asking}
				pending={landing.pending}
				projectName={projectName}
				unfinished={state.note !== undefined}
			/>
		</div>
	);
}
