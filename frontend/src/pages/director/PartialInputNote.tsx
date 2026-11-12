import { default as Info } from 'lucide-react/dist/esm/icons/info';

import { toneBorder, toneSurface, toneText } from '../../lib/tones.ts';

/**
 * Qualifies a cycle that completed on part of the fleet summary: its agent did not read every page,
 * so its suggestions may miss work further down the ranked queue. Neutral, not a warning tone: the
 * cycle worked, and this says what it was based on.
 */
export function PartialInputNote({ className = '' }: { className?: string }) {
	return (
		<div
			className={`flex items-start gap-1.5 rounded-md border p-2 text-xs ${toneBorder.neutral} ${toneSurface.neutral} ${toneText.neutral} ${className}`}>
			<Info className="mt-px h-3.5 w-3.5 shrink-0" />
			<span className="break-words">
				Partial input: this cycle's agent read only part of the fleet summary, so its
				suggestions may miss work further down the queue.
			</span>
		</div>
	);
}
