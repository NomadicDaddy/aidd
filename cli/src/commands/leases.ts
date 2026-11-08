import { readFeatureLeaseClaims } from 'aidd-shared/metadata/feature-leases';
import { resolve } from 'node:path';

const USAGE = `Usage: aidd leases [project-dir]

List the feature leases held against a project (default: the current directory). Every claim is
shown with its feature, run, pid and process start identity, and whether its holder may still be
alive. This command only reads: a lease is released by its run, or cleared automatically once its
holder's process is gone. A claim marked "holder may be alive" stays until that process stops.

Exit codes: 0 done, 1 some lease directory could not be read, 2 usage error.`;

export async function runLeasesCommand(argv: string[]): Promise<number> {
	if (argv[0] === '--help' || argv[0] === '-h') {
		console.log(USAGE);
		return 0;
	}
	if (argv.length > 1) {
		console.error(`aidd leases takes at most one project directory.\n\n${USAGE}`);
		return 2;
	}
	const projectDir = resolve(argv[0] ?? process.cwd());
	const { claims, unreadable } = await readFeatureLeaseClaims(projectDir);
	if (claims.length === 0 && unreadable.length === 0) {
		console.log(`No feature leases are held against ${projectDir}.`);
		return 0;
	}
	for (const { name, possiblyAlive, record } of claims) {
		if (record === null) {
			console.log(`unreadable claim ${name}: counted as held by an unknown run`);
			continue;
		}
		const state = possiblyAlive
			? 'held: holder may be alive'
			: 'holder gone: cleared at the next acquire or reap';
		const startId = record.startId ?? 'none';
		console.log(
			`${record.featureId}  run ${record.runId}  pid ${String(record.pid)}  start ${startId}  ${state}`,
		);
	}
	// An incomplete inspection must never read as "none held": name what couldn't be read.
	for (const dir of unreadable) console.error(`could not read ${dir}: its leases are unknown`);
	return unreadable.length > 0 ? 1 : 0;
}
