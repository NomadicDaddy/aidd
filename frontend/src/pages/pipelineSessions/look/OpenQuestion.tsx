import type { ReactNode } from 'react';

import type { SessionRound } from '../../../api/types.ts';

import { useLookAnswers } from '../../../hooks/useLookAnswers.ts';
import { questionBar } from '../../../lib/landing.ts';
import { NOTHING_BUILT } from '../../../lib/lookAnswers.ts';
import { type Question, questionPoint } from '../../../lib/question.ts';
import { toSend } from '../../../lib/sending.ts';
import { BarFrame, BarLine, SendButton, type Sending } from './BarParts.tsx';
import { LookFold } from './LookFold.tsx';
import { LookNote } from './LookNote.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { SendNote } from './SendNote.tsx';

/** Why the same question stands here again. */
function AnsweredBefore({
	question: { question },
	round,
}: {
	question: Question;
	round: SessionRound | undefined;
}) {
	const before = round?.points.find(({ title }) => title === question);
	if (before === undefined) return null;
	return (
		<LookNote title="The run stopped before it had built anything." tone="amber">
			<p className="break-words whitespace-pre-line">Your answer was: {before.text}</p>
		</LookNote>
	);
}

/** What a run asked before it had built anything: the question, and then the session's own report. */
export function OpenQuestion({
	children,
	projectName,
	question,
	round,
	sending,
	sessionId,
}: {
	children: ReactNode;
	projectName: string;
	question: Question;
	/** What the session was told when it began, if it was an answer. */
	round: SessionRound | undefined;
	sending: Sending;
	sessionId: string;
}) {
	const { answers, change, kept } = useLookAnswers(sessionId, NOTHING_BUILT);
	const bar = questionBar(answers, question, { busy: false, unsaved: [] }, round);
	const send = (): void =>
		sending.send({ head: null, ...toSend(answers, [questionPoint(question)]) });
	return (
		<div className="space-y-5 [&_button]:scroll-mb-36 [&_textarea]:scroll-mb-36">
			<AnsweredBefore question={question} round={round} />
			<QuestionCard answers={answers} onChange={change} question={question} />
			<LookFold note="Steps and logs" title="Technical details">
				<div className="space-y-5">{children}</div>
			</LookFold>
			<BarFrame>
				<SendNote {...sending} projectName={projectName} question />
				<div className="flex items-center gap-3">
					<BarLine bar={bar} kept={kept} />
					<SendButton bar={bar} onSend={send} sending={sending} />
				</div>
			</BarFrame>
		</div>
	);
}
