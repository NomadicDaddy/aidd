import type { ReactNode } from 'react';

import { useLookAnswers } from '../../../hooks/useLookAnswers.ts';
import { questionBar } from '../../../lib/landing.ts';
import { NOTHING_BUILT } from '../../../lib/lookAnswers.ts';
import { type Question, questionPoint } from '../../../lib/question.ts';
import { toSend } from '../../../lib/sending.ts';
import { BarFrame, BarLine, SendButton, type Sending } from './BarParts.tsx';
import { LookFold } from './LookFold.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { SendNote } from './SendNote.tsx';

/** What a run asked before it had built anything: the question, and then the session's own report. */
export function OpenQuestion({
	children,
	projectName,
	question,
	sending,
	sessionId,
}: {
	children: ReactNode;
	projectName: string;
	question: Question;
	sending: Sending;
	sessionId: string;
}) {
	const { answers, change, kept } = useLookAnswers(sessionId, NOTHING_BUILT);
	const points = [questionPoint(question)];
	const bar = questionBar({ answers, look: { busy: false, unsaved: [] }, points });
	return (
		<div className="space-y-5 [&_button]:scroll-mb-36 [&_textarea]:scroll-mb-36">
			<QuestionCard answers={answers} onChange={change} question={question} />
			<LookFold note="Steps and logs" title="Technical details">
				<div className="space-y-5">{children}</div>
			</LookFold>
			<BarFrame>
				<SendNote {...sending} projectName={projectName} question />
				<div className="flex items-center gap-3">
					<BarLine bar={bar} kept={kept} />
					<SendButton
						bar={bar}
						onSend={() => sending.send({ head: null, ...toSend(answers, points) })}
						sending={sending}
					/>
				</div>
			</BarFrame>
		</div>
	);
}
