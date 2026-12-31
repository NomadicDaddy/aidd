import { useState } from 'react';

import type { PipelineSessionLook } from '../../../api/types.ts';

import { Button } from '../../../components/ui/button.tsx';
import { CardHeader } from '../../../components/ui/card.tsx';
import { cn } from '../../../lib/cn.ts';
import { textareaClass } from '../../../lib/formStyles.ts';
import {
	isAnswered,
	type LookAnswers,
	progressLine,
	type Verdict,
	withText,
	withVerdict,
} from '../../../lib/lookAnswers.ts';
import {
	changeReasons,
	type LookPoint,
	lookPoints,
	SHOWN_POINTS,
} from '../../../lib/lookPoints.ts';
import { PointCard } from './PointCard.tsx';

interface LookPointsProps {
	answers: LookAnswers;
	/** False when this browser's storage refuses them. */
	kept: boolean;
	look: PipelineSessionLook;
	onChange: (answers: LookAnswers) => void;
	sessionId: string;
}

function ExtraPoints({ answers, onChange }: Pick<LookPointsProps, 'answers' | 'onChange'>) {
	const { extra } = answers;
	// Only a field just added takes the cursor; those a reload brings back don't.
	const [added, setAdded] = useState<null | number>(null);
	return (
		<div className="space-y-3">
			{extra.map((text, at) => (
				<div key={at}>
					<label
						className="mb-1 block text-sm font-semibold text-foreground"
						htmlFor={`another-point-${at}`}>
						Another point
					</label>
					<textarea
						autoFocus={added === at}
						className={cn(textareaClass, 'max-w-none')}
						id={`another-point-${at}`}
						onChange={(event) =>
							onChange({ ...answers, extra: extra.with(at, event.target.value) })
						}
						value={text}
					/>
					<Button
						aria-label={`Remove another point ${at + 1}`}
						onClick={() => onChange({ ...answers, extra: extra.toSpliced(at, 1) })}
						size="touch"
						variant="ghost">
						Remove
					</Button>
				</div>
			))}
			<Button
				onClick={() => {
					setAdded(extra.length);
					onChange({ ...answers, extra: [...extra, ''] });
				}}
				size="touch"
				variant="secondary">
				Add another point
			</Button>
		</div>
	);
}

function headingOf(count: number): string {
	if (count === 0) return 'Nothing here needs your eyes';
	return count === 1 ? 'Please look at this' : 'Please look at these';
}

function introOf({ list }: PipelineSessionLook, points: readonly LookPoint[]): string {
	if (points.length > 0) {
		const pictured = points.some(({ pictures }) => pictures.length > 0);
		return `Say “Good”, or write what is wrong.${pictured ? ' A picture opens large.' : ''}`;
	}
	const met = list?.criteria.length ?? 0;
	if (met === 0) return 'The review found nothing that only you can judge.';
	return `The review found ${met === 1 ? 'the one point' : `all ${met} points`} met.`;
}

/** What a fault's text starts with: what is wrong, and why. */
function prefillOf({ fault, text, title }: LookPoint): string {
	return fault ? `${title.replace(/\.$/u, '')}: ${text}` : '';
}

function Progress({
	answers,
	kept,
	points,
}: { points: readonly LookPoint[] } & Pick<LookPointsProps, 'answers' | 'kept'>) {
	if (points.length === 0 && answers.extra.length === 0) return null;
	const ids = points.map(({ id }) => id);
	return (
		<p className="text-sm" role="status">
			<span className="font-semibold text-foreground">{progressLine(answers, ids)}</span>
			<span className="block text-muted-foreground">
				{kept
					? 'Saved in this browser'
					: 'This browser can’t save your answers. They are lost when you close the page.'}
			</span>
		</p>
	);
}

/** What a person judges in held work, with their answers. */
export function LookPoints({ answers, kept, look, onChange, sessionId }: LookPointsProps) {
	const points = lookPoints(look);
	// Once every point that stands here is answered, the others come by themselves.
	const firstAnswered = (now: LookAnswers): boolean =>
		points.slice(0, SHOWN_POINTS).every(({ id }) => isAnswered(now, id));
	const [all, setAll] = useState(() => firstAnswered(answers));
	const judge = (point: LookPoint, verdict: Verdict): void => {
		const next = withVerdict(answers, point.id, verdict, prefillOf(point));
		if (firstAnswered(next)) setAll(true);
		onChange(next);
	};
	const shown = all ? points : points.slice(0, SHOWN_POINTS);
	const why = changeReasons(look);
	const source = { head: look.head, sessionId };
	return (
		<section aria-labelledby="look-heading" className="flex flex-col items-stretch gap-3.5">
			<CardHeader
				className="mb-0"
				description={introOf(look, points)}
				id="look-heading"
				title={headingOf(points.length)}
			/>
			{shown.map((point) => (
				<PointCard
					answer={answers.points[point.id]}
					key={point.id}
					onText={(text) => onChange(withText(answers, point.id, text))}
					onVerdict={(verdict) => judge(point, verdict)}
					point={point}
					source={source}
					why={why}
				/>
			))}
			{shown.length < points.length ? (
				<Button
					className="self-start"
					onClick={() => setAll(true)}
					size="touch"
					variant="secondary">
					Show the others ({points.length - shown.length})
				</Button>
			) : null}
			<ExtraPoints answers={answers} onChange={onChange} />
			<Progress answers={answers} kept={kept} points={points} />
		</section>
	);
}
