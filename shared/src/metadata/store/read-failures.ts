import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature } from '../features.ts';

/** A feature directory whose `feature.json` exists but will not load. */
export interface FeatureReadFailure {
	directory: string;
	message: string;
}

/** Every record under `.aidd/features` that loads, and every one whose file exists but won't. */
export interface FeatureEntries {
	failures: FeatureReadFailure[];
	features: Feature[];
}

// A record that will not load looks, from listFeatures, exactly like a deleted one: the feature
// silently disappears from selection, stats, the run's scope audit and validation (observed: an
// agent amending a spec wrote a raw newline inside a JSON string, and the feature stayed invisible
// for a whole iteration; a blockingContext set to null made check-features report 260 valid of 261,
// #50327). Reading every entry once and keeping both outcomes lets callers say so out loud instead
// of inferring a deletion. Entries are read concurrently: they are independent files, so a
// sequential await only serialised I/O latency (28.9 ms against 4.8 ms on a 329-feature backlog).
export async function readFeatureEntries(
	metadataDir: string,
	readFeature: (directory: string) => Promise<Feature>,
): Promise<FeatureEntries> {
	const featuresDir = join(metadataDir, 'features');
	let entries: string[];
	try {
		entries = await readdir(featuresDir);
	} catch {
		return { failures: [], features: [] };
	}
	type EntryResult = { failure: FeatureReadFailure } | { feature: Feature } | null;
	const results = await Promise.all(
		entries.map(async (entry): Promise<EntryResult> => {
			try {
				return { feature: await readFeature(entry) };
			} catch (error) {
				// A directory with no feature.json at all is scaffolding or a stray path, not a
				// corrupted record — only report entries whose record exists but will not load.
				const exists = await stat(join(featuresDir, entry, 'feature.json')).then(
					() => true,
					() => false,
				);
				if (!exists) return null;
				const message = error instanceof Error ? error.message : String(error);
				return { failure: { directory: entry, message } };
			}
		}),
	);
	const features: Feature[] = [];
	const failures: FeatureReadFailure[] = [];
	for (const result of results) {
		if (result === null) continue;
		if ('feature' in result) features.push(result.feature);
		else failures.push(result.failure);
	}
	failures.sort((left, right) => left.directory.localeCompare(right.directory));
	return { failures, features };
}

export async function collectFeatureReadFailures(
	metadataDir: string,
	readFeature: (directory: string) => Promise<Feature>,
): Promise<FeatureReadFailure[]> {
	return (await readFeatureEntries(metadataDir, readFeature)).failures;
}
