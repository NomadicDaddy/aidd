import { isAnswerPoint } from 'aidd-shared/runs/sent-rules';
import { useId, useState } from 'react';

import type { PointAnswer, Verdict } from '../../../lib/lookAnswers.ts';
import type { LookPoint } from '../../../lib/lookPoints.ts';
import type { Tone } from '../../../lib/tones.ts';

import { Button } from '../../../components/ui/button.tsx';
import { cn } from '../../../lib/cn.ts';
import { toneText } from '../../../lib/tones.ts';
import { LookFold } from './LookFold.tsx';
import { EdgeCard } from './LookNote.tsx';
import { LookLog, LookPictures, type LookSource } from './LookPictures.tsx';
import { RecordChangeFolds } from './RecordChangeFolds.tsx';
import { WrittenField } from './WrittenField.tsx';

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

function Written({ id, written }: LookPoint) {
	if (written === undefined) return null;
	return (
		<p className={cn(textClass, 'whitespace-pre-line')}>
			<strong className="text-foreground">
				{isAnswerPoint(id) ? 'Your answer:' : 'You wrote:'}
			</strong>{' '}
			{written}
		</p>
	);
}

function Logs({ paths = [], source }: { paths: string[] | undefined; source: LookSource }) {
	return paths.map((path) => (
		<LookFold key={path} note={path.split('/').at(-1)} title="Log">
			<LookLog path={path} source={source} />
		</LookFold>
	));
}

/** What the two buttons say, and the field the second one opens. */
function verdictWords({ fault, id, written }: LookPoint): Record<'field' | Verdict, string> {
	if (written !== undefined && !isAnswerPoint(id))
		return { field: 'What is still wrong?', good: 'Good', wrong: 'Still wrong' };
	const field = 'What is wrong?';
	return fault
		? { field, good: 'Fine as it is', wrong: 'Has to be fixed' }
		: { field, good: 'Good', wrong: 'Something is wrong' };
}

function Answer({
	answer,
	labelledBy,
	onText,
	onVerdict,
	point,
}: {
	labelledBy: string;
} & Pick<PointCardProps, 'answer' | 'onText' | 'onVerdict' | 'point'>) {
	const [pressed, setPressed] = useState(false);
	const words = verdictWords(point);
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
				<WrittenField
					focused={pressed}
					label={words.field}
					onText={onText}
					text={answer.text}
				/>
			) : null}
		</>
	);
}

/** One thing to judge: its pictures, what is asked, and the two answers. */
export function PointCard({ answer, point, source, why, ...answering }: PointCardProps) {
	const titleId = useId();
	const { changes, kind, pictures, text, title } = point;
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
					<Written {...point} />
					{text === '' ? null : <p className={textClass}>{text}</p>}
					<Logs paths={point.logs} source={source} />
					{changes === undefined ? null : (
						<RecordChangeFolds changes={changes} why={why} />
					)}
					<Answer answer={answer} labelledBy={titleId} point={point} {...answering} />
				</div>
			</div>
		</EdgeCard>
	);
}
