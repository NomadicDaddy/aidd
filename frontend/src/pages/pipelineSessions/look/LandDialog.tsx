import { useId } from 'react';

import type { PipelineSessionLook } from '../../../api/types.ts';

import { Button } from '../../../components/ui/button.tsx';
import { Dialog, DialogBody, DialogFooter, DialogPanel } from '../../../components/ui/dialog.tsx';
import { taskLine, unmetTitles } from '../../../lib/landing.ts';

interface LandDialogProps {
	/** How many points nobody has judged, of how many. */
	left: { of: number; open: number };
	look: PipelineSessionLook;
	onClose: () => void;
	onLand: () => void;
	open: boolean;
	pending: boolean;
	projectName: string;
	/** Set when the run stopped before the work was finished. */
	unfinished: boolean;
}

function Doubts({ left, look, unfinished }: Pick<LandDialogProps, 'left' | 'look' | 'unfinished'>) {
	const unmet = unmetTitles(look);
	return (
		<div className="space-y-2 font-semibold text-foreground">
			{unfinished ? <p>This work isn’t finished.</p> : null}
			{left.open === 0 ? null : (
				<p>
					{left.of === 1
						? 'You haven’t looked at it yet.'
						: `You haven’t looked at ${left.open} of ${left.of} points.`}
				</p>
			)}
			{unmet.length === 0 ? null : (
				<div>
					<p>The review says this isn’t met:</p>
					<ul className="mt-1 list-disc space-y-1 pl-5 font-normal">
						{unmet.map((title, at) => (
							<li className="break-words" key={`${at}:${title}`}>
								{title}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}

/** What isn't good yet, what landing does, and what comes after it. */
function LandDialogBody(props: { id: string } & LandDialogProps) {
	const { id, look, projectName } = props;
	const task = taskLine(look);
	const todo = look.list?.afterLanding ?? [];
	return (
		<DialogBody className="mt-3 space-y-3 text-sm leading-6 text-muted-foreground" id={id}>
			<Doubts {...props} />
			<ul className="list-disc space-y-1 pl-5">
				<li>The version on this page becomes part of {projectName} on this computer.</li>
				{task === undefined ? null : <li className="break-words">{task}</li>}
				<li>Nothing is published.</li>
			</ul>
			{todo.length === 0 ? null : (
				<div>
					<p className="font-semibold text-foreground">After it lands</p>
					<ul className="mt-1 list-disc space-y-1 pl-5">
						{todo.map((item) => (
							<li className="break-words" key={item.todo}>
								{item.todo}
							</li>
						))}
					</ul>
				</div>
			)}
		</DialogBody>
	);
}

/** The question before landing. */
export function LandDialog(props: LandDialogProps) {
	const { onClose, onLand, open, pending } = props;
	const titleId = useId();
	const bodyId = useId();
	// Closing it while the work lands would look as if that had been stopped.
	const close = pending ? () => undefined : onClose;
	return (
		<Dialog
			aria-describedby={bodyId}
			aria-labelledby={titleId}
			initialFocus="container"
			onClose={close}
			open={open}
			role="alertdialog">
			<DialogPanel className="flex max-h-[calc(100dvh-3rem)] w-full max-w-lg flex-col p-5">
				<h2 className="text-base font-semibold text-foreground" id={titleId}>
					Land this work?
				</h2>
				<LandDialogBody {...props} id={bodyId} />
				<DialogFooter className="mt-5">
					<Button disabled={pending} onClick={onClose} size="touch" variant="secondary">
						Not yet
					</Button>
					<Button disabled={pending} onClick={onLand} size="touch" variant="primary">
						{pending ? 'Landing…' : 'Land it'}
					</Button>
				</DialogFooter>
			</DialogPanel>
		</Dialog>
	);
}
