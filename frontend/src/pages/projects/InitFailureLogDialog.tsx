import { useQuery } from '@tanstack/react-query';
import { default as Loader2 } from 'lucide-react/dist/esm/icons/loader-2';
import { default as X } from 'lucide-react/dist/esm/icons/x';

import type { ProjectInitFailure } from '../../api/types.ts';

import { getProjectInitFailureLog } from '../../api/projects.ts';
import { IconButton } from '../../components/ui/button.tsx';
import { Dialog, DialogBody, DialogPanel } from '../../components/ui/dialog.tsx';
import { cn } from '../../lib/cn.ts';
import { toneText } from '../../lib/tones.ts';

export type InitFailureLogState =
	| { kind: 'empty' }
	| { kind: 'error'; message: string }
	| { kind: 'loading' }
	| { kind: 'text'; text: string };

/**
 * The viewer's body for each state. The log is plain text in a `<pre>`, so React escapes it:
 * markup-shaped output shows as written and is never parsed.
 * @param props The state to show.
 * @param props.state Loading, a request error, an empty log, or the log text.
 * @returns The body element.
 */
export function InitFailureLogContent({ state }: { state: InitFailureLogState }) {
	switch (state.kind) {
		case 'empty':
			return <p className="text-xs text-muted-foreground">The log is empty.</p>;
		case 'error':
			return (
				<p className={cn('text-xs', toneText.red)} role="alert">
					Could not load the log: {state.message}
				</p>
			);
		case 'loading':
			return (
				<p className="flex items-center gap-2 text-xs text-muted-foreground">
					<Loader2 className="h-3.5 w-3.5 animate-spin" />
					Loading the log…
				</p>
			);
		case 'text':
			return (
				<pre className="rounded-md border border-border bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground">
					{state.text}
				</pre>
			);
	}
}

/**
 * Shows one failed init's log in the app, fetched through the authenticated API client. Mounted
 * only while open: the query is fetched on open with its own abort signal and is dropped from
 * the cache when the viewer closes (gcTime 0), so reopening after a token change or a dismissal
 * asks the server again instead of showing a cached copy.
 * @param props The failure and the close handler.
 * @param props.failure The failure whose log is shown.
 * @param props.onClose Closes the viewer.
 * @returns The dialog.
 */
export function InitFailureLogDialog({
	failure,
	onClose,
}: {
	failure: ProjectInitFailure;
	onClose: () => void;
}) {
	const log = useQuery({
		gcTime: 0,
		queryFn: ({ signal }) => getProjectInitFailureLog(failure.id, signal),
		queryKey: ['project-init-failure-log', failure.id],
		retry: false,
		staleTime: 0,
	});
	let state: InitFailureLogState;
	if (log.isPending) state = { kind: 'loading' };
	else if (log.isError) state = { kind: 'error', message: log.error.message };
	else if (log.data.length === 0) state = { kind: 'empty' };
	else state = { kind: 'text', text: log.data };

	return (
		<Dialog
			aria-labelledby="init-failure-log-title"
			initialFocus="container"
			onClose={onClose}
			open
			overlayClassName="focus:outline-none"
			role="dialog">
			<DialogPanel className="flex max-h-[calc(100vh-3rem)] w-full max-w-4xl flex-col overflow-hidden">
				<div className="flex items-start justify-between gap-3 border-b border-border p-4">
					<div className="min-w-0">
						<h2
							className="text-lg font-semibold text-foreground"
							id="init-failure-log-title">
							Init log: {failure.name}
						</h2>
						<p className="mt-0.5 font-mono text-xs break-all text-muted-foreground">
							{failure.targetPath}
						</p>
					</div>
					<IconButton ariaLabel="Close init log" onClick={onClose} variant="ghost">
						<X className="h-4 w-4" />
					</IconButton>
				</div>
				<DialogBody className="p-4">
					<InitFailureLogContent state={state} />
				</DialogBody>
			</DialogPanel>
		</Dialog>
	);
}
