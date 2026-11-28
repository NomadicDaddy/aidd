import { scrubSecretFields } from 'aidd-shared/lib/secretScrubber';
import { writeFile } from 'node:fs/promises';

/**
 * Writes a Director cycle artifact (its context or its output) with every credential scrubbed,
 * and returns the scrubbed value, so the caller keeps using exactly what was written: the context
 * that feeds the direct prompt is the one in the file the CLI fallback reads (audit-secret-
 * handling-retention-1793522799-pipeline-shell-step-and-director-text-reaches-storage-…).
 * @param path The artifact file.
 * @param value The context or output to write.
 * @returns The scrubbed value that was written.
 */
export async function writeCycleArtifact<T>(path: string, value: T): Promise<T> {
	const scrubbed = scrubSecretFields(value) as T;
	await writeFile(path, `${JSON.stringify(scrubbed, null, 2)}\n`);
	return scrubbed;
}
