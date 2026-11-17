import { default as ClipboardCopy } from 'lucide-react/dist/esm/icons/clipboard-copy';
import { Fragment, type ReactNode } from 'react';
import { toast } from 'sonner';

import { cn } from '../../lib/cn.ts';
import { formatFilesystemPath } from '../../lib/formatters.ts';
import { IconButton } from '../ui/button.tsx';

/**
 * A filesystem path on screen.
 *
 * The normalisation and the `font-mono` travel together on purpose. Splitting them is how the same
 * project directory ended up rendering as `d:\applications\aidd` in Geist Sans in the project header
 * and `D:/applications/aidd` in Geist Mono on a tab two clicks away: each call site made its own
 * decision about the face, and nobody made one about the case or the separators at all.
 *
 * `title` carries the full path so a truncated one is still recoverable on hover — the class that
 * cuts it (`truncate`, `break-all`) is the caller's, since only the caller knows its column.
 *
 * A caller that renders a *shortened* path — a basename in a narrow column — passes `title` to say
 * what the hover should recover instead, because the displayed text is no longer the whole answer.
 *
 * `wrapAtSeparators` is for a path that wraps instead of truncating. `break-all` splits wherever the
 * line runs out, so a worktree hash broke mid-token and the second line read as a separate path
 * starting `3/audits/…`. With it, the path breaks after a `/` first and splits a segment only when
 * that segment alone is wider than the line.
 */
export function FilePath({
	className,
	copyable = false,
	path,
	title,
	wrapAtSeparators = false,
}: {
	className?: string;
	copyable?: boolean;
	path: null | string;
	title?: string;
	wrapAtSeparators?: boolean;
}) {
	const display = formatFilesystemPath(path);
	const full = formatFilesystemPath(title ?? path);
	const value = (
		<PathText
			className={className}
			display={display}
			full={full}
			wrapAtSeparators={wrapAtSeparators}
		/>
	);
	if (!copyable || !full) return value;
	return (
		<span className="flex min-w-0 items-center gap-2">
			{value}
			<CopyPathButton full={full} />
		</span>
	);
}

/** The path itself, in the mono face, with the full path on hover. */
function PathText({
	className,
	display,
	full,
	wrapAtSeparators,
}: {
	className: string | undefined;
	display: string;
	full: string;
	wrapAtSeparators: boolean;
}) {
	return (
		<span
			className={cn('font-mono', wrapAtSeparators && 'break-words', className)}
			title={full}>
			{wrapAtSeparators ? breakAfterSeparators(display) : display}
		</span>
	);
}

function CopyPathButton({ full }: { full: string }) {
	return (
		<IconButton
			ariaLabel="Copy project path"
			className="shrink-0"
			onClick={() => {
				void navigator.clipboard
					.writeText(full)
					.then(() => toast.success('Project path copied'))
					.catch(() => toast.error('Clipboard write failed'));
			}}
			variant="ghost">
			<ClipboardCopy aria-hidden="true" className="h-4 w-4" />
		</IconButton>
	);
}

/** The path's segments, with a break opportunity after each `/` so the separator ends its line. */
function breakAfterSeparators(display: string): ReactNode[] {
	return display.split(/(?<=\/)/).map((segment, index) => (
		<Fragment key={index}>
			{index > 0 && <wbr />}
			{segment}
		</Fragment>
	));
}
