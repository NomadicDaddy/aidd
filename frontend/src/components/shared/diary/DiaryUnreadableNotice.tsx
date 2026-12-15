import type { DiarySkippedFile } from '../../../api/types/diary.ts';

import { cn } from '../../../lib/cn.ts';
import { toneBorder, toneSurface, toneText } from '../../../lib/tones.ts';
import { FilePath } from '../FilePath.tsx';

// Diary files the last scan couldn't read, such as an entry whose frontmatter doesn't parse or
// whose date disagrees with its path (diary-frontmatter-parse-failure-is-reported). Without this,
// such an entry would simply be missing from the feed. Amber: an explicit unreadable state that
// the operator can act on, while the rest of the diary still works. A status region, announced once
// without taking focus; the paths stay plain text so they can be selected and copied.

const SHOWN_ROWS = 3;
function SkippedList({ files, showProject }: { files: DiarySkippedFile[]; showProject: boolean }) {
	return (
		<ul className="mt-2 space-y-1">
			{files.map((file) => (
				<li className="min-w-0" key={`${file.project}/${file.path}`}>
					{showProject ? <span>{file.project} · </span> : null}
					<FilePath path={file.path} wrapAtSeparators />
					<span className="text-muted-foreground"> {file.reason}</span>
				</li>
			))}
		</ul>
	);
}

export function DiaryUnreadableNotice({
	showProject = false,
	skipped,
}: {
	/** The all-projects view names each file's project, since two can share a relative path. */
	showProject?: boolean;
	skipped: DiarySkippedFile[];
}) {
	if (skipped.length === 0) return null;
	const rest = skipped.slice(SHOWN_ROWS);
	return (
		<div
			className={cn(
				'rounded-lg border px-4 py-3 text-sm',
				toneBorder.amber,
				toneSurface.amber,
			)}
			role="status">
			<p className={cn('font-medium', toneText.amber)}>
				{skipped.length === 1
					? '1 diary file could not be read.'
					: `${skipped.length} diary files could not be read.`}
			</p>
			<SkippedList files={skipped.slice(0, SHOWN_ROWS)} showProject={showProject} />
			{rest.length > 0 ? (
				<details className="mt-2">
					<summary className="cursor-pointer">Show {rest.length} more</summary>
					<SkippedList files={rest} showProject={showProject} />
				</details>
			) : null}
		</div>
	);
}
