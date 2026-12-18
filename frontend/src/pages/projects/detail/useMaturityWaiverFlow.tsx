import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';

import type { MaturityWaiverChange } from '../../../api/maturity.ts';
import type { MaturityWaiverKind } from '../../../api/types.ts';

import { useUpdateMaturityWaiver } from '../../../hooks/useProjects.ts';
import { WAIVER_KIND_COPY } from './maturityOverviewUtils.ts';
import { MaturityWaiverDialog } from './MaturityWaiverDialog.tsx';

/**
 * The waive-or-restore flow both maturity surfaces share. `onToggleSkip(slug, true)` opens the
 * dialog for a reason or decision; `onToggleSkip(slug, false)` restores the row at once. Each save
 * changes one slug, so nothing a stale view holds can overwrite another row's waiver.
 * @param projectId The project.
 * @returns The toggle handler, the pending flag and the dialog to render.
 */
export function useMaturityWaiverFlow(projectId: string): {
	dialog: ReactNode;
	isPending: boolean;
	onToggleSkip: (slug: string, waive: boolean) => void;
} {
	const mutation = useUpdateMaturityWaiver(projectId);
	const [target, setTarget] = useState<null | string>(null);

	function save(change: MaturityWaiverChange, done: string): void {
		mutation.mutate(change, {
			onError: (error) =>
				toast.error(error instanceof Error ? error.message : 'Waiver update failed'),
			onSuccess: () => {
				setTarget(null);
				toast.success(done);
			},
		});
	}

	function onToggleSkip(slug: string, waive: boolean): void {
		if (waive) setTarget(slug);
		else save({ slug, state: 'applicable' }, `Restored ${slug}`);
	}

	function confirm(kind: MaturityWaiverKind, text: string): void {
		if (target === null) return;
		const label = WAIVER_KIND_COPY[kind].label.toLowerCase();
		save({ slug: target, state: kind, text }, `Marked ${target} ${label}`);
	}

	const dialog =
		target === null ? null : (
			<MaturityWaiverDialog
				isPending={mutation.isPending}
				label={target}
				onClose={() => setTarget(null)}
				onConfirm={confirm}
			/>
		);
	return { dialog, isPending: mutation.isPending, onToggleSkip };
}
