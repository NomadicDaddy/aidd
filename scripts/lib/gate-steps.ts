/**
 * The gate's step lists, as the smokestack runner reads them from scripts/smokestack/smokestack.json.
 *
 * Read through `smokestack.ts --list --json`, the runner's stable listing for exactly this kind of
 * reader (check:smoke-docs, check:gates-wired), so a config the runner would refuse is refused here
 * the same way, and the lists are the ones a run takes, with the fast lane's replacements applied.
 */
import { join } from 'node:path';

export interface GateStep {
	description: string;
	name: string;
	run: string[];
}

export interface GateSteps {
	fast: GateStep[];
	qc: GateStep[];
}

const RUNNER_PATH = join('scripts', 'smokestack', 'smokestack.ts');

function asSteps(value: unknown, where: string): GateStep[] {
	if (!Array.isArray(value)) throw new Error(`the runner's listing has no ${where} list`);
	return value.map((item: unknown, index) => {
		const step = item as Partial<GateStep>;
		const run = step.run;
		if (
			typeof step.name !== 'string' ||
			typeof step.description !== 'string' ||
			!Array.isArray(run) ||
			!run.every((part) => typeof part === 'string')
		) {
			throw new Error(`the runner's listing has a malformed ${where} step at ${index}`);
		}
		return { description: step.description, name: step.name, run };
	});
}

/** Both step lists for the repository at `root`. Throws when the runner refuses its config. */
export function readGateSteps(root: string): GateSteps {
	const listing = Bun.spawnSync([process.execPath, RUNNER_PATH, '--list', '--json'], {
		cwd: root,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (listing.exitCode !== 0) {
		const reason = `${listing.stderr.toString()}${listing.stdout.toString()}`.trim();
		throw new Error(`the smokestack runner could not list this repository's gate: ${reason}`);
	}
	const parsed = JSON.parse(listing.stdout.toString()) as { fast?: unknown; qc?: unknown };
	return { fast: asSteps(parsed.fast, 'fast'), qc: asSteps(parsed.qc, 'qc') };
}
