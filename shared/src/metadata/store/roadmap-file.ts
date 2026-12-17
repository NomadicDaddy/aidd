import { type Roadmap, roadmapSchema } from '../roadmap.ts';
import { InvalidRoadmapError } from './errors.ts';

/**
 * roadmap.json's text as the store reads it: JSON, then the roadmap schema. Shared with callers that
 * must plan from the exact bytes they hash (a milestone merge's preview token), so they parse what
 * they read once instead of reading the file a second time.
 */
export function parseRoadmapFile(raw: string, filePath: string): Roadmap {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new InvalidRoadmapError({
			cause: error,
			filePath,
			raw,
		});
	}
	return roadmapSchema.parse(parsed);
}
