import type { ComponentProps, ReactNode } from 'react';

import type { PipelineSessionLook, SessionRound } from '../../../api/types.ts';
import type { LookPoint } from '../../../lib/lookPoints.ts';
import type { LookState } from '../../../lib/lookState.ts';
import type { Sending } from './BarParts.tsx';
import type { Landing } from './LandBar.tsx';

import { Button } from '../../../components/ui/button.tsx';
import { CardHeader } from '../../../components/ui/card.tsx';
import { useLookAnswers } from '../../../hooks/useLookAnswers.ts';
import { formatDate } from '../../../lib/formatters.ts';
import { landingObstacle } from '../../../lib/landing.ts';
import { questionPoint } from '../../../lib/question.ts';
import { pointsToJudge } from '../../../lib/roundPoints.ts';
import { EarlierAnswers } from './EarlierAnswers.tsx';
import { LandBar } from './LandBar.tsx';
import { LookFolds } from './LookFolds.tsx';
import { EdgeCard, LookNote } from './LookNote.tsx';
import { LookPoints } from './LookPoints.tsx';
import { QuestionCard } from './QuestionCard.tsx';

function AfterLanding({
	look: { list },
	onDone,
}: {
	look: PipelineSessionLook;
	/** Offered once the work has landed. */
	onDone?: () => void;
}) {
	const items = list?.afterLanding ?? [];
	if (items.length === 0) return null;
	return (
		<EdgeCard label="after-landing-heading" tone="neutral">
			<CardHeader
				className="mb-2"
				id="after-landing-heading"
				title={onDone === undefined ? 'After it lands' : 'Still to do'}
			/>
			<ul className="max-w-[75ch] space-y-3 text-sm leading-6">
				{items.map(({ otherwise, todo }) => (
					<li key={todo}>
						<p className="break-words text-foreground">{todo}</p>
						<p className="break-words text-muted-foreground">
							If nobody does it: {otherwise}
						</p>
					</li>
				))}
			</ul>
			{onDone === undefined ? null : (
				<Button className="mt-3" onClick={onDone} size="touch" variant="secondary">
					Done
				</Button>
			)}
		</EdgeCard>
	);
}

/** What is known about a task that is still open after the landing. */
function openTaskText({ failed, result }: Landing): string {
	if (failed) return 'aidd didn’t answer, so it isn’t clear yet whether the task is closed.';
	return result?.detail
		? `Closing the task didn’t work: ${result.detail}`
		: 'Nobody has closed the task yet.';
}

/** Landed, and whether its task was closed with it. */
function LandedNote({
	landing,
	look,
	projectName,
}: Pick<SessionLookViewProps, 'landing' | 'look' | 'projectName'>) {
	const { landedAt, taskOpen } = look;
	if (landedAt === null) return null;
	if (!taskOpen)
		return (
			<LookNote
				title={`Done. This work is part of ${projectName} on this computer.`}
				tone="emerald">
				It landed {formatDate(landedAt)}. Publishing it is a question of its own.
			</LookNote>
		);
	const { failed, land, pending, result } = landing;
	return (
		<LookNote
			title={`The work is part of ${projectName}, but its task is still open.`}
			tone="amber">
			<p className="break-words whitespace-pre-line" role="status">
				{openTaskText(landing)}
			</p>
			<Button
				className="mt-3"
				disabled={pending}
				onClick={() => land(look)}
				size="touch"
				variant="secondary">
				{failed || result?.detail ? 'Try again' : 'Close the task'}
			</Button>
		</LookNote>
	);
}

function Notes({
	landing,
	look,
	projectName,
	state: { asks, note },
}: Pick<SessionLookViewProps, 'landing' | 'look' | 'projectName' | 'state'>) {
	const { unsaved } = look;
	const obstacle = asks ? landingObstacle(look, projectName) : undefined;
	const files =
		unsaved.length === 1 ? 'one changed file is' : `${unsaved.length} changed files are`;
	return (
		<>
			<LandedNote landing={landing} look={look} projectName={projectName} />
			{note === undefined ? null : (
				<LookNote title={note.title} tone="amber">
					{note.text}
				</LookNote>
			)}
			{unsaved.length > 0 ? (
				<LookNote title="The run stopped before its last changes were saved." tone="amber">
					Nothing is lost: {files} still in the separate copy. aidd starts nothing new
					there and lands nothing, so that it can’t overwrite them. “Technical details”
					names the folder and the files.
				</LookNote>
			) : null}
			{obstacle === undefined ? null : (
				<LookNote title={obstacle.title} tone="amber">
					{obstacle.text}
				</LookNote>
			)}
		</>
	);
}

function About({ records }: Pick<PipelineSessionLook, 'records'>) {
	const texts = records.map(({ description }) => description).filter((text) => text !== '');
	if (texts.length === 0) return null;
	return (
		<div className="max-w-[75ch] space-y-2 text-sm leading-6 break-words">
			{texts.map((text) => (
				<p key={text}>{text}</p>
			))}
		</div>
	);
}

interface SessionLookViewProps {
	/** The session's own report, shown in the last fold. */
	children: ReactNode;
	landing: Landing;
	look: PipelineSessionLook;
	projectName: string;
	/** The points this session was sent, which a second look asks about. */
	round: SessionRound | undefined;
	sending: Sending;
	sessionId: string;
	state: LookState;
}

function pointsOf(
	{ question }: LookState,
	look: PipelineSessionLook,
	round: SessionRound | undefined,
): LookPoint[] {
	return question === undefined ? pointsToJudge(look, round) : [questionPoint(question)];
}

/** The question a run waits with, or else what there is to judge. */
function Asked({
	state: { asks, question },
	...rest
}: ComponentProps<typeof LookPoints> & Pick<SessionLookViewProps, 'state'>) {
	const { answers, onChange } = rest;
	if (question !== undefined)
		return <QuestionCard answers={answers} onChange={onChange} question={question} />;
	const { look, points, sessionId } = rest;
	return asks ? (
		<LookPoints
			answers={answers}
			look={look}
			onChange={onChange}
			points={points}
			sessionId={sessionId}
		/>
	) : null;
}

/** What to look at in a session's work, then everything else about it in folds. */
export function SessionLookView(props: SessionLookViewProps) {
	const { children, look, round, sessionId, state } = props;
	const { answers, change, kept } = useLookAnswers(sessionId, look.head);
	const { command, head, landedAt, records } = look;
	const landed = landedAt !== null;
	const points = pointsOf(state, look, round);
	const done = () => change({ ...answers, afterLandingDone: true });
	return (
		// The bar at the bottom never covers the field or button one is in.
		<div className="space-y-5 [&_button]:scroll-mb-36 [&_textarea]:scroll-mb-36">
			<About records={records} />
			<Notes {...props} />
			{landed ? null : <EarlierAnswers head={head} sessionId={sessionId} />}
			{landed && !answers.afterLandingDone ? (
				<AfterLanding look={look} onDone={done} />
			) : null}
			<Asked {...props} answers={answers} onChange={change} points={points} />
			{landed ? null : <AfterLanding look={look} />}
			<LookFolds
				command={state.landable ? command : null}
				look={look}
				source={{ head, sessionId }}>
				{children}
			</LookFolds>
			<LandBar {...props} answers={answers} kept={kept} points={points} />
		</div>
	);
}
