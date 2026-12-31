import { useId, useState } from 'react';

import type { PointAnswer, Verdict } from '../../../lib/lookAnswers.ts';
import type { LookPoint } from '../../../lib/lookPoints.ts';
import type { Tone } from '../../../lib/tones.ts';

import { Button } from '../../../components/ui/button.tsx';
import { cn } from '../../../lib/cn.ts';
import { textareaClass } from '../../../lib/formStyles.ts';
import { showFocusedField } from '../../../lib/showFocusedField.ts';
import { toneText } from '../../../lib/tones.ts';
import { EdgeCard } from './LookNote.tsx';
import { LookPictures, type LookSource } from './LookPictures.tsx';
import { RecordChangeFolds } from './RecordChangeFolds.tsx';

const titleClass = 'mt-1 text-base font-semibold break-words text-foreground';
const textClass = 'mt-1 max-w-[75ch] text-sm leading-6 break-words text-muted-foreground';

function toneOf(point: LookPoint): Tone {
	if (point.fault) return 'red';
	return point.toSee ? 'neutral' : 'teal';
}

interface PointCardProps {
	answer: PointAnswer | undefined;
	onText: (text: string) => void;
	onVerdict: (verdict: Verdict) => void;
	point: LookPoint;
	source: LookSource;
	why: ReadonlyMap<string, string>;
}

function WrongText({
	focused,
	onText,
	text,
}: {
	/** True when a press just opened it; a reload brings it back without taking the cursor. */
	focused: boolean;
	onText: (text: string) => void;
	text: string;
}) {
	const id = useId();
	return (
		<div className="mt-3">
			<label className="mb-1 block text-sm font-semibold text-foreground" htmlFor={id}>
				What is wrong?
			</label>
			<textarea
				autoFocus={focused}
				className={cn(textareaClass, 'max-w-none')}
				id={id}
				onChange={(event) => onText(event.target.value)}
				onFocus={(event) => {
					const { currentTarget: field } = event;
					field.setSelectionRange(field.value.length, field.value.length);
					showFocusedField(event);
				}}
				value={text}
			/>
		</div>
	);
}

function Answer({
	answer,
	fault,
	labelledBy,
	onText,
	onVerdict,
}: {
	fault: boolean;
	labelledBy: string;
} & Pick<PointCardProps, 'answer' | 'onText' | 'onVerdict'>) {
	const [pressed, setPressed] = useState(false);
	const words = fault
		? { good: 'Fine as it is', wrong: 'Has to be fixed' }
		: { good: 'Good', wrong: 'Something is wrong' };
	const press = (verdict: Verdict): void => {
		setPressed(true);
		onVerdict(verdict);
	};
	return (
		<>
			<div aria-labelledby={labelledBy} className="mt-3 flex flex-wrap gap-2" role="group">
				{(['good', 'wrong'] as const).map((verdict) => (
					<Button
						aria-pressed={answer?.verdict === verdict}
						key={verdict}
						onClick={() => press(verdict)}
						size="touch"
						variant="secondary">
						{words[verdict]}
					</Button>
				))}
			</div>
			{answer?.verdict === 'wrong' ? (
				<WrongText focused={pressed} onText={onText} text={answer.text} />
			) : null}
		</>
	);
}

/** One thing to judge: its pictures, what is asked, and the two answers. */
export function PointCard({ answer, point, source, why, ...answering }: PointCardProps) {
	const titleId = useId();
	const { changes, fault, kind, pictures, text, title } = point;
	const tone = toneOf(point);
	const pictured = pictures.length > 0;
	return (
		<EdgeCard
			className="@container"
			label={titleId}
			tone={answer?.verdict === 'good' ? 'emerald' : tone}>
			<div className={cn('grid grid-cols-1 gap-5', pictured && '@min-[44rem]:grid-cols-2')}>
				{pictured ? (
					<LookPictures pictures={pictures} source={source} title={title} />
				) : null}
				<div className="min-w-0">
					<p className={cn('text-sm font-semibold', toneText[tone])}>{kind}</p>
					<h3 className={titleClass} id={titleId}>
						{title}
					</h3>
					<p className={textClass}>{text}</p>
					{changes === undefined ? null : (
						<RecordChangeFolds changes={changes} why={why} />
					)}
					<Answer answer={answer} fault={fault} labelledBy={titleId} {...answering} />
				</div>
			</div>
		</EdgeCard>
	);
}
