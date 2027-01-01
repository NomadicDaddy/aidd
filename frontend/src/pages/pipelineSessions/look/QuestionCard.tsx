import { useState } from 'react';

import type { LookAnswers } from '../../../lib/lookAnswers.ts';

import { Button } from '../../../components/ui/button.tsx';
import { CardHeader } from '../../../components/ui/card.tsx';
import {
	isChosen,
	ownAnswer,
	type Question,
	withChoice,
	withOwnAnswer,
} from '../../../lib/question.ts';
import { EdgeCard } from './LookNote.tsx';
import { WrittenField } from './WrittenField.tsx';

interface QuestionCardProps {
	answers: LookAnswers;
	onChange: (answers: LookAnswers) => void;
	question: Question;
}

/** A button for each choice, and one for an answer of one's own. */
function Choices({
	answers,
	onChange,
	onOwn,
	own,
	question: { choices },
}: { onOwn: () => void; own: boolean } & QuestionCardProps) {
	if (choices.length === 0) return null;
	return (
		<div aria-labelledby="question-text" className="mt-3 flex flex-wrap gap-2" role="group">
			{choices.map((choice) => (
				<Button
					aria-pressed={isChosen(answers, choice)}
					className="h-auto max-w-full py-2 text-left whitespace-normal"
					key={choice}
					onClick={() => onChange(withChoice(answers, choice))}
					size="touch"
					variant="secondary">
					{choice}
				</Button>
			))}
			<Button aria-pressed={own} onClick={onOwn} size="touch" variant="secondary">
				Something else
			</Button>
		</div>
	);
}

/** The one thing to answer while a run waits for it. */
export function QuestionCard(props: QuestionCardProps) {
	const { answers, onChange, question } = props;
	const [pressed, setPressed] = useState(false);
	const { given, text } = ownAnswer(answers, question);
	const write = (written: string): void => onChange(withOwnAnswer(answers, written));
	const writeOwn = (): void => {
		setPressed(true);
		write(text);
	};
	const how =
		question.choices.length > 0 ? 'Choose, or write your own answer.' : 'Write your answer.';
	return (
		<section aria-labelledby="question-heading" className="flex flex-col items-stretch gap-3.5">
			<CardHeader
				className="mb-0"
				description={how}
				id="question-heading"
				title="One question before it goes on"
			/>
			<EdgeCard label="question-text" tone="teal">
				<h3
					className="max-w-[75ch] text-base font-semibold break-words whitespace-pre-line text-foreground"
					id="question-text">
					{question.question}
				</h3>
				<Choices {...props} onOwn={writeOwn} own={given} />
				{given ? (
					<WrittenField
						focused={pressed}
						label="Your answer"
						onText={write}
						text={text}
					/>
				) : null}
			</EdgeCard>
		</section>
	);
}
