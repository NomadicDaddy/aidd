import { useState } from 'react';

import type { PipelineSessionLook, SessionLanding, SessionRound } from '../../../api/types.ts';
import type { LookAnswers } from '../../../lib/lookAnswers.ts';
import type { LookPoint } from '../../../lib/lookPoints.ts';
import type { LookState } from '../../../lib/lookState.ts';

import {
	landBar,
	type LandBarStand,
	landingObstacle,
	refusalText,
	unjudged,
} from '../../../lib/landing.ts';
import { toSend } from '../../../lib/sending.ts';
import { toneText } from '../../../lib/tones.ts';
import { BarButton, BarFrame, BarLine, SendButton, type Sending } from './BarParts.tsx';
import { LandDialog } from './LandDialog.tsx';
import { SendNote } from './SendNote.tsx';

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

/** One main action: the points go back while there are any, and otherwise the work can land. */
function BarAction({
	bar,
	landing,
	onAsk,
	onSend,
	sending,
}: Pick<LandBarProps, 'landing' | 'sending'> & {
	bar: LandBarStand;
	onAsk: () => void;
	onSend: () => void;
}) {
	const { blocked, filled, offered, question, toSend: count } = bar;
	if (question || count > 0) return <SendButton bar={bar} onSend={onSend} sending={sending} />;
	return offered ? (
		<BarButton
			disabled={blocked !== undefined || landing.pending}
			onClick={onAsk}
			variant={filled ? 'primary' : 'secondary'}>
			Land it
		</BarButton>
	) : null;
}

// The new version starts without answers, so there is nothing to send then; why nothing was sent is
// still said, until the person lands it.
function movedOn({ landing, sending }: LandBarProps): boolean {
	const landed = landing.failed || landing.result !== undefined;
	return sending.result?.refusal === 'work-moved' && !landed;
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
		<BarFrame>
			{bar.toSend > 0 || movedOn(props) ? (
				<SendNote {...sending} projectName={projectName} question={bar.question} />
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
		</BarFrame>
	);
}
