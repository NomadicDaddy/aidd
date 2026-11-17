import { readFeatureLeaseClaims } from 'aidd-shared/metadata/feature-leases';
import { resolve } from 'node:path';

const USAGE = `Usage: aidd leases [project-dir]

List the feature leases held against a project (default: the current directory). Every claim is
shown with its feature, run, pid and process start identity, and whether its holder may still be
alive. This command only reads: a lease is released by its run, or cleared automatically once its
holder's process is gone. A claim marked "holder may be alive" stays until that process stops.

Exit codes: 0 done, 1 some lease directory could not be read, 2 usage error.`;

/**
 * Help, or a usage error, before anything is read.
 * @param argv - The command's arguments.
 * @returns The exit code when the command ends here, or undefined to go on.
 */
function usageExit(argv: string[]): number | undefined {
	if (argv[0] === '--help' || argv[0] === '-h') {
		console.log(USAGE);
		return 0;
	}
	if (argv.length > 1) {
		console.error(`aidd leases takes at most one project directory.\n\n${USAGE}`);
		return 2;
	}
	return undefined;
}

export async function runLeasesCommand(argv: string[]): Promise<number> {
	const usage = usageExit(argv);
	if (usage !== undefined) return usage;
	const projectDir = resolve(argv[0] ?? process.cwd());
	const { claims, unreadable } = await readFeatureLeaseClaims(projectDir);
	if (claims.length === 0 && unreadable.length === 0) {
		console.log(`No feature leases are held against ${projectDir}.`);
		return 0;
	}
	for (const claim of claims) console.log(claimLine(claim));
	return reportUnreadable(unreadable);
}

/**
 * An incomplete inspection must never read as "none held": name what couldn't be read.
 * @param unreadable - The lease directories that couldn't be listed.
 * @returns The exit code: 1 when any couldn't be read.
 */
function reportUnreadable(unreadable: readonly string[]): number {
	for (const dir of unreadable) console.error(`could not read ${dir}: its leases are unknown`);
	return unreadable.length > 0 ? 1 : 0;
}

/**
 * One claim as the listing prints it.
 * @param claim - A claim and whether its holder may be alive.
 * @returns Its line.
 */
function claimLine({
	name,
	possiblyAlive,
	record,
}: Awaited<ReturnType<typeof readFeatureLeaseClaims>>['claims'][number]): string {
	if (record === null) return `unreadable claim ${name}: counted as held by an unknown run`;
	const state = possiblyAlive
		? 'held: holder may be alive'
		: 'holder gone: cleared at the next acquire or reap';
	const startId = record.startId ?? 'none';
	return `${record.featureId}  run ${record.runId}  pid ${String(record.pid)}  start ${startId}  ${state}`;
}
