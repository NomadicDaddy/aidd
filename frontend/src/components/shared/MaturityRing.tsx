import type { ReactNode } from 'react';

import type { MaturityBadge } from '../../api/types/maturity.ts';

import { cn } from '../../lib/cn.ts';
import { isFullyMatured } from '../../lib/maturityState.ts';
import { toneStroke } from '../../lib/tones.ts';

interface MaturityRingProps {
	ariaLabel?: string;
	centerCaption?: ReactNode;
	className?: string;
	/** The badge's coverage, percent and state: the arc and its tone read from these alone. */
	maturity: Pick<MaturityBadge, 'coverage' | 'percent' | 'state'>;
	showCenterLabel?: boolean;
	size?: number;
}

/* The ring draws evidence coverage, the same figure as its centre and the coverage chip: the arc
   runs the badge's percent of the way round. It used to draw the seven stages, which a deferral
   settles, so a complete checklist at 11/38 showed a full green ring around "29%". Stage status
   has its own rows on the project page.

   Painted through Tailwind `stroke-*` utilities rather than SVG `stroke` attributes so the ring
   theme-swaps like everything else. Emerald is claimed only by a project whose applicable
   evidence is all fresh (isFullyMatured); any other arc is neutral. */
const TRACK_STROKE_CLASS = 'stroke-border';

function describeArc(cx: number, cy: number, radius: number, endDegrees: number): string {
	const start = polarToCartesian(cx, cy, radius, endDegrees);
	const end = polarToCartesian(cx, cy, radius, 0);
	const largeArc = endDegrees <= 180 ? 0 : 1;
	return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 0 ${end.x} ${end.y}`;
}

function polarToCartesian(cx: number, cy: number, radius: number, angleDegrees: number) {
	const angleRadians = ((angleDegrees - 90) * Math.PI) / 180;
	return {
		x: cx + radius * Math.cos(angleRadians),
		y: cy + radius * Math.sin(angleRadians),
	};
}

export function MaturityRing({
	ariaLabel,
	centerCaption,
	className,
	maturity,
	showCenterLabel = false,
	size = 56,
}: MaturityRingProps) {
	const cx = size / 2;
	const cy = size / 2;
	const stroke = Math.max(4, Math.round(size * 0.1));
	const radius = (size - stroke) / 2;
	const percent =
		maturity.state === 'unavailable' ? 0 : Math.min(100, Math.max(0, maturity.percent));
	const arcClass = isFullyMatured(maturity) ? toneStroke.emerald : toneStroke.neutral;
	return (
		<div
			aria-label={ariaLabel ?? 'Project evidence coverage ring'}
			className={cn('relative inline-flex items-center justify-center', className)}
			role="img"
			style={{ height: size, width: size }}>
			<svg height={size} viewBox={`0 0 ${size} ${size}`} width={size}>
				<circle
					className={TRACK_STROKE_CLASS}
					cx={cx}
					cy={cy}
					fill="none"
					r={radius}
					strokeWidth={stroke}
				/>
				<CoverageArc
					className={arcClass}
					cx={cx}
					cy={cy}
					percent={percent}
					radius={radius}
					stroke={stroke}
				/>
			</svg>
			{showCenterLabel ? (
				<div
					className={cn(
						'pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center leading-tight font-semibold text-foreground',
						size <= 36 ? 'text-2xs tabular-nums' : 'text-sm',
					)}>
					<span>{Math.round(percent)}%</span>
					{centerCaption ? (
						<span className="text-2xs font-medium text-muted-foreground">
							{centerCaption}
						</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/** The covered share of the ring: a full circle at 100%, an arc from the top below it, nothing at 0. */
function CoverageArc({
	className,
	cx,
	cy,
	percent,
	radius,
	stroke,
}: {
	className: string;
	cx: number;
	cy: number;
	percent: number;
	radius: number;
	stroke: number;
}) {
	if (percent <= 0) return null;
	if (percent >= 100) {
		return (
			<circle
				className={className}
				cx={cx}
				cy={cy}
				data-coverage-arc="100"
				fill="none"
				r={radius}
				strokeWidth={stroke}
			/>
		);
	}
	return (
		<path
			className={className}
			d={describeArc(cx, cy, radius, (percent / 100) * 360)}
			data-coverage-arc={String(Math.round(percent))}
			fill="none"
			strokeLinecap="round"
			strokeWidth={stroke}
		/>
	);
}
