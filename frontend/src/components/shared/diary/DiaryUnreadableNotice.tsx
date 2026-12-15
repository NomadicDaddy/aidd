import type { DiarySkippedFile } from '../../../api/types/diary.ts';

import { cn } from '../../../lib/cn.ts';
import { toneBorder, toneSurface, toneText } from '../../../lib/tones.ts';
import { DisclosureMarker } from '../DisclosureMarker.tsx';
import { FilePath } from '../FilePath.tsx';

// Diary files the last scan couldn't read, such as an entry whose frontmatter doesn't parse or
// whose date disagrees with its path, and diary folders it couldn't read at all
// (diary-frontmatter-parse-failure-is-reported). Without this, such entries would simply be missing
// from the feed. Amber: an explicit unreadable state that the operator can act on, while the rest
// of the diary still works. A status region, announced once without taking focus; the paths stay
// plain text so they can be selected and copied, each with its reason on the line beneath.

const SHOWN_ROWS = 3;

function count(n: number, noun: string): string {
	return `${String(n)} diary ${noun}${n === 1 ? '' : 's'}`;
}

/** "2 diary files and 1 diary folder could not be read.", or one folder named by its project. */
function heading(skipped: DiarySkippedFile[]): string {
	const folders = skipped.filter(({ kind }) => kind === 'folder');
	const files = skipped.length - folders.length;
	const [onlyFolder] = folders;
	if (files === 0 && folders.length === 1 && onlyFolder) {
		return `${onlyFolder.project}'s diary folder could not be read.`;
	}
	const parts = [
		...(files > 0 ? [count(files, 'file')] : []),
		...(folders.length > 0 ? [count(folders.length, 'folder')] : []),
	];
	return `${parts.join(' and ')} could not be read.`;
}

function SkippedList({ files, showProject }: { files: DiarySkippedFile[]; showProject: boolean }) {
	return (
		<ul className="mt-2 space-y-2">
			{files.map((file) => (
				<li className="min-w-0" key={`${file.project}/${file.path}`}>
					<div>
						{showProject ? <span>{file.project} · </span> : null}
						{file.kind === 'folder' ? (
							// FilePath drops a trailing slash, and here it is what marks the row as a folder.
							<span className="font-mono break-words">{file.path}</span>
						) : (
							<FilePath path={file.path} wrapAtSeparators />
						)}
					</div>
					<div className="text-muted-foreground">{file.reason}</div>
				</li>
			))}
		</ul>
	);
}

export function DiaryUnreadableNotice({
	showProject = false,
	skipped,
}: {
	/** The all-projects view names each row's project, since two can share a relative path. */
	showProject?: boolean;
	/** Folder rows first, as the API orders them: a folder hides every entry in its project. */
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
			<p className={cn('font-medium', toneText.amber)}>{heading(skipped)}</p>
			<SkippedList files={skipped.slice(0, SHOWN_ROWS)} showProject={showProject} />
			{rest.length > 0 ? (
				<details className="group mt-2">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm outline-none marker:content-none focus-visible:ring-2 focus-visible:ring-ring/80">
						<DisclosureMarker />
						Show {rest.length} more
					</summary>
					<SkippedList files={rest} showProject={showProject} />
				</details>
			) : null}
		</div>
	);
}
