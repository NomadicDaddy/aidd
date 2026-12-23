/**
 * Process-table probing for the reaper: one in-flight scan, shared by concurrent callers.
 */

import type { ProcessTableEntry, ProcessTableLister } from './processTable.ts';

export interface TableReading {
	rows: ProcessTableEntry[];
	/** When the scan began, in Unix milliseconds: the rows are never older than this. */
	startedAt: number;
}

export class TableProbe {
	/** Bumped per probe, so a settling probe only retires the in-flight slot if it still owns it. */
	private generation = 0;
	/** In-flight probe, shared by concurrent callers so a slow table is paid for once. */
	private inFlight: Promise<null | TableReading> | undefined;
	private readonly listTable: ProcessTableLister;

	constructor(listTable: ProcessTableLister) {
		this.listTable = listTable;
	}

	/**
	 * Probe the table, coalescing concurrent callers onto one in-flight probe so a slow scan is
	 * paid for once. Deliberately NOT a time-based freshness cache: handing a "recent enough" table
	 * to a scheduled snapshot starves the sampling the reaper is built on, since a server is only
	 * linked to the run through short-lived shells, and a skipped sample can miss one.
	 * @param force Start a new scan even when one is running: that one may have begun before the
	 * child the caller is looking for was started.
	 */
	async probe(force = false): Promise<null | TableReading> {
		if (!force && this.inFlight) return await this.inFlight;

		const startedAt = Date.now();
		const generation = (this.generation += 1);
		const pending = (async () => {
			try {
				const rows = await this.listTable();
				return rows === null ? null : { rows, startedAt };
			} finally {
				// Only retire the slot if a later (forced) probe has not already claimed it.
				if (this.generation === generation) this.inFlight = undefined;
			}
		})();
		this.inFlight = pending;
		return await pending;
	}
}
