import { useId, useState } from 'react';

import { Button } from '../../../components/ui/button.tsx';
import { Dialog, DialogFooter, DialogPanel } from '../../../components/ui/dialog.tsx';
import { useSessionEvidence } from '../../../hooks/useSessionLook.ts';
import { cn } from '../../../lib/cn.ts';

/** The version of a session's work whose files are shown. */
export interface LookSource {
	head: string;
	sessionId: string;
}

function countOf(at: number, { length }: readonly string[]): string {
	return `${at + 1} of ${length}`;
}

function Picture({
	alt,
	className,
	path,
	source,
}: {
	alt: string;
	className: string;
	path: string;
	source: LookSource;
}) {
	const { data, isError } = useSessionEvidence({ ...source, path });
	if (data?.kind === 'picture') return <img alt={alt} className={className} src={data.content} />;
	const failed = isError || data !== undefined;
	return (
		<span className="flex min-h-32 items-center justify-center p-3 text-center text-sm text-muted-foreground">
			{failed ? 'This picture can’t be shown.' : 'Loading the picture…'}
		</span>
	);
}

interface LookPicturesProps {
	pictures: readonly string[];
	source: LookSource;
	/** What the pictures show. */
	title: string;
}

function PictureViewer({
	at,
	onShow,
	pictures,
	source,
	title,
}: LookPicturesProps & {
	/** Which picture is open; null when none is. */
	at: null | number;
	onShow: (at: null | number) => void;
}) {
	const headingId = useId();
	const [full, setFull] = useState(false);
	const show = (next: null | number): void => {
		setFull(false);
		onShow(next);
	};
	const path = at === null ? undefined : pictures[at];
	return (
		<Dialog aria-labelledby={headingId} onClose={() => show(null)} open={path !== undefined}>
			<DialogPanel className="w-full max-w-[min(94rem,96vw)] p-4 sm:p-5">
				<h2 className="font-semibold break-words text-foreground" id={headingId}>
					{title}
				</h2>
				{path === undefined || at === null ? null : (
					<>
						<p aria-live="polite" className="text-sm text-muted-foreground">
							{countOf(at, pictures)}
						</p>
						<div
							aria-label="Picture"
							className="my-3 max-h-[50dvh] overflow-auto rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/80 sm:max-h-[70dvh]"
							role="region"
							tabIndex={full ? 0 : undefined}>
							<Picture
								alt={title}
								className={cn(
									'mx-auto block',
									full
										? 'max-w-none'
										: 'max-h-[50dvh] max-w-full sm:max-h-[70dvh]',
								)}
								path={path}
								source={source}
							/>
						</div>
						<DialogFooter>
							<Button
								aria-pressed={full}
								onClick={() => setFull(!full)}
								size="touch"
								variant="secondary">
								Full size
							</Button>
							{pictures.length > 1 ? (
								<Button
									onClick={() => show((at + 1) % pictures.length)}
									size="touch"
									variant="secondary">
									Next picture
								</Button>
							) : null}
							<Button onClick={() => show(null)} size="touch" variant="secondary">
								Close
							</Button>
						</DialogFooter>
					</>
				)}
			</DialogPanel>
		</Dialog>
	);
}

/** The previews of a point; each opens large. */
export function LookPictures({ pictures, source, title }: LookPicturesProps) {
	const [shown, setShown] = useState<null | number>(null);
	return (
		<div className="@container">
			<div
				className={
					pictures.length > 1
						? 'grid grid-cols-1 content-start gap-2 @min-[22rem]:grid-cols-2'
						: 'grid grid-cols-1'
				}>
				{pictures.map((picture, at) => (
					<button
						aria-label={`Open picture ${countOf(at, pictures)}: ${title}`}
						className="block min-h-11 min-w-0 overflow-hidden rounded-lg border border-border bg-muted text-left outline-none hover:border-accent/50 focus-visible:ring-2 focus-visible:ring-ring/80"
						key={picture}
						onClick={() => setShown(at)}
						type="button">
						<Picture
							alt=""
							className="block max-h-65 w-full object-cover object-top"
							path={picture}
							source={source}
						/>
					</button>
				))}
			</div>
			<PictureViewer
				at={shown}
				onShow={setShown}
				pictures={pictures}
				source={source}
				title={title}
			/>
		</div>
	);
}

/** The end of a saved log, as plain text. */
export function LookLog({ path, source }: { path: string; source: LookSource }) {
	const { data, isError } = useSessionEvidence({ ...source, path });
	if (data === undefined && !isError) return <p>Loading the log…</p>;
	if (data?.kind !== 'text') return <p>This log can’t be shown as text.</p>;
	return (
		<>
			{data.truncated ? <p>Only the end of this log is shown.</p> : null}
			<pre
				aria-label="Log"
				className="max-h-96 overflow-auto rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring/80"
				role="region"
				tabIndex={0}>
				{data.content}
			</pre>
		</>
	);
}
