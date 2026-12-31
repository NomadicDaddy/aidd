// What `aidd land` answers, for a person on the command line and, with --json, for the panel.

import { z } from 'zod';

/** Why nothing landed, where the panel has words of its own for it. A refusal without one of these is
 * told by its lines alone. */
export const LAND_REFUSALS = [
	/** Another run, or another change to the project, is under way. */
	'busy',
	/** The project's own checkout has changes nobody committed. */
	'checkout-dirty',
	/** The project's checkout isn't on a branch. */
	'detached',
	/** The project has a version the held work doesn't build on. */
	'project-moved',
	/** The session may still add to the work. */
	'session-open',
	/** Saving the held work's records was cut short, and somebody changed one of them since. */
	'unfinished-publication',
	/** The held work isn't the version that was looked at. */
	'work-moved',
] as const;

export type LandRefusal = (typeof LAND_REFUSALS)[number];

export interface LandReport {
	lines: string[];
	ok: boolean;
	refusal?: LandRefusal | undefined;
}

const landReportSchema = z.strictObject({
	lines: z.array(z.string()),
	ok: z.boolean(),
	refusal: z.enum(LAND_REFUSALS).optional(),
});

/** The report `aidd land --json` printed as its only line, or undefined for any other output. */
export function parseLandReport(stdout: string): LandReport | undefined {
	try {
		const read = landReportSchema.safeParse(JSON.parse(stdout));
		return read.success ? read.data : undefined;
	} catch {
		return undefined;
	}
}
