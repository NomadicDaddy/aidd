import { default as Copy } from 'lucide-react/dist/esm/icons/copy';
import { toast } from 'sonner';

import type { PipelineHeldWork } from '../../api/types.ts';

import { Button } from '../ui/button.tsx';

async function copyCommand(command: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(command);
		toast.success('Command copied');
	} catch {
		toast.error('Could not copy command');
	}
}

/** Where an ended session's held work waits, and the command that lands it. */
export function HeldWorkNote({ held }: { held: PipelineHeldWork }) {
	return (
		<div className="space-y-1.5 text-sm">
			<p>
				Held for review on <code className="font-mono break-all">{held.branch}</code>. After
				review, land it with:
			</p>
			<div className="flex items-start gap-2">
				<code className="min-w-0 rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all">
					{held.command}
				</code>
				<Button
					aria-label="Copy the aidd land command"
					onClick={() => void copyCommand(held.command)}
					size="icon"
					variant="ghost">
					<Copy aria-hidden="true" className="h-3.5 w-3.5" />
				</Button>
			</div>
		</div>
	);
}
