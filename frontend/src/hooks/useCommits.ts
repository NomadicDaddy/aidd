import { useQuery } from '@tanstack/react-query';

import type { RunRecord } from '../api/types.ts';

import { getProjectCommitDiff } from '../api/projects.ts';
import { getRunCommits } from '../api/runs.ts';

// Ledger lines are appended once at run finalization and never rewritten, and a commit's
// patch is immutable by definition — both queries cache indefinitely per key.
export function useRunCommits(id: string | undefined) {
	return useQuery({
		enabled: Boolean(id),
		queryFn: ({ signal }) => getRunCommits(id ?? '', signal),
		queryKey: ['run-commits', id],
		staleTime: Infinity,
	});
}

/**
 * Where a finished run's held work is. Unlike its commits this changes, when someone lands it, so it
 * is read again on focus and keyed by status, so a run that ends while open is read then.
 */
export function useRunHeldWork(run: Pick<RunRecord, 'id' | 'status'>) {
	return useQuery({
		enabled: run.status !== 'queued' && run.status !== 'running',
		queryFn: ({ signal }) => getRunCommits(run.id, signal),
		queryKey: ['run-held', run.id, run.status],
		select: (data) => ({ held: data.held }),
		staleTime: 30_000,
	});
}

export function useCommitDiff(projectId: string, sha: null | string) {
	return useQuery({
		enabled: sha !== null && projectId.length > 0,
		queryFn: ({ signal }) => getProjectCommitDiff(projectId, sha ?? '', signal),
		queryKey: ['commit-diff', projectId, sha],
		staleTime: Infinity,
	});
}
