// Choose each dependency's target version and classify the update. Pure, so the rules are tested
// without a registry.

/** How a spec is written. Only these three are ever edited. */
export type SpecStyle = 'caret' | 'exact' | 'tilde' | 'unsupported';

/** How far an update moves. */
export type UpdateLevel = 'major' | 'minor' | 'patch';

const CORE = String.raw`\d+\.\d+\.\d+`;
const EXACT = new RegExp(String.raw`^${CORE}(?:-[0-9A-Za-z.-]+)?$`);
const STABLE = new RegExp(`^${CORE}$`);

/**
 * Read a spec's style.
 * @param spec The requested spec from the manifest.
 * @returns caret, tilde, exact, or unsupported for anything else (workspace:, catalog:, git, tags,
 *   compound ranges).
 */
export function specStyle(spec: string): SpecStyle {
	if (EXACT.test(spec)) return 'exact';
	if (spec.startsWith('^') && STABLE.test(spec.slice(1))) return 'caret';
	if (spec.startsWith('~') && STABLE.test(spec.slice(1))) return 'tilde';
	return 'unsupported';
}

/**
 * Whether a version is a stable release. Prereleases (`-rc.1`, `-beta`, `-next.3`) never count.
 * @param version A version string.
 * @returns True for a plain major.minor.patch.
 */
export function isStable(version: string): boolean {
	return STABLE.test(version);
}

function major(version: string): string {
	return version.split('.')[0] ?? '';
}

function newest(versions: string[]): string | undefined {
	return [...versions].sort((a, b) => Bun.semver.order(b, a))[0];
}

/**
 * Compare two versions.
 * @param a A version.
 * @param b Another version.
 * @returns True when a is newer than b.
 */
export function isNewer(a: string, b: string): boolean {
	return Bun.semver.order(a, b) > 0;
}

/** What the target rule needs to know about one dependency. */
export interface TargetInput {
	includeMajor: boolean;
	resolved: string;
	style: SpecStyle;
	/** The Update column: the newest version the spec's own range allows. */
	update: string;
	/** Every published version, from `bun info <pkg> versions --json`. */
	versions: string[];
}

/** The chosen target, if any, and the newest stable major it left out. */
export interface TargetChoice {
	skippedMajor?: string;
	target?: string;
}

/**
 * Pick a target. A range takes the Update column; an exact pin takes the newest stable version in
 * its resolved major; `--include-major` takes the newest stable version for both. Prereleases never
 * qualify, and a target at or below the resolved version is dropped, so nothing is downgraded.
 * @param input The dependency's spec style, versions and flags.
 * @returns The target, and any newer major that was skipped.
 */
export function chooseTarget(input: TargetInput): TargetChoice {
	const stable = input.versions.filter(isStable);
	const newestStable = newest(stable);
	let target: string | undefined;
	if (input.includeMajor) {
		target = newestStable;
	} else if (input.style === 'exact') {
		target = newest(stable.filter((version) => major(version) === major(input.resolved)));
	} else {
		target = isStable(input.update) ? input.update : undefined;
	}
	const choice: TargetChoice = {};
	if (target !== undefined && isNewer(target, input.resolved)) choice.target = target;
	const reached = choice.target ?? input.resolved;
	if (newestStable !== undefined && major(newestStable) !== major(reached)) {
		if (isNewer(newestStable, reached)) choice.skippedMajor = newestStable;
	}
	return choice;
}

/**
 * Classify an update by comparing the resolved version with the target.
 * @param resolved The version installed now.
 * @param target The version it moves to.
 * @returns major, minor or patch.
 */
export function updateLevel(resolved: string, target: string): UpdateLevel {
	const [fromMajor, fromMinor] = resolved.split('.');
	const [toMajor, toMinor] = target.split('.');
	if (fromMajor !== toMajor) return 'major';
	if (fromMinor !== toMinor) return 'minor';
	return 'patch';
}

/**
 * Write the new spec. Spernakit and derived apps pin exactly; anything else keeps its own style.
 * @param style The current spec's style.
 * @param target The target version.
 * @param exactPins True when package.json carries `spernakit_version`.
 * @returns The spec to write.
 */
export function nextSpec(style: SpecStyle, target: string, exactPins: boolean): string {
	if (exactPins || style === 'exact') return target;
	return style === 'caret' ? `^${target}` : `~${target}`;
}

/** One dependency in one workspace, and what the skill will do with it. */
export interface Candidate {
	field: string;
	level?: UpdateLevel;
	manifestPath: string;
	name: string;
	newSpec?: string;
	reason?: string;
	resolved: string;
	skippedMajor?: string;
	spec: string;
	status: 'held' | 'major-skipped' | 'not-changed' | 'update';
	target?: string;
	workspace: string;
}

/** Everything the classifier needs about one outdated row. */
export interface RowInput {
	exactPins: boolean;
	field: string;
	hold?: { reason: string; version?: string };
	includeMajor: boolean;
	manifestPath: string;
	name: string;
	resolved: string;
	spec: string;
	update: string;
	/** Published versions, or undefined when they couldn't be read. */
	versions: string[] | undefined;
	workspace: string;
}

/**
 * Decide what happens to one dependency. A hold wins at every level; an unsupported spec or
 * unreadable version list changes nothing; otherwise the target rule decides.
 * @param input The dependency, its versions, its hold and the run's flags.
 * @returns The candidate, with its status and reason.
 */
export function classifyRow(input: RowInput): Candidate {
	const { field, manifestPath, name, resolved, spec, workspace } = input;
	const base = { field, manifestPath, name, resolved, spec, workspace };
	if (input.hold) {
		const at = input.hold.version === undefined ? '' : ` at ${input.hold.version}`;
		return { ...base, reason: `held${at}: ${input.hold.reason}`, status: 'held' };
	}
	const style = specStyle(spec);
	if (style === 'unsupported') {
		return {
			...base,
			reason: `spec \`${spec}\` is not a plain version, ^ or ~ range`,
			status: 'not-changed',
		};
	}
	if (input.versions === undefined) {
		return {
			...base,
			reason: 'its published versions could not be read',
			status: 'not-changed',
		};
	}
	const choice = chooseTarget({
		includeMajor: input.includeMajor,
		resolved,
		style,
		update: input.update,
		versions: input.versions,
	});
	const skipped = choice.skippedMajor === undefined ? {} : { skippedMajor: choice.skippedMajor };
	if (choice.target !== undefined) {
		const level = updateLevel(resolved, choice.target);
		const newSpec = nextSpec(style, choice.target, input.exactPins);
		return { ...base, ...skipped, level, newSpec, status: 'update', target: choice.target };
	}
	if (choice.skippedMajor !== undefined) {
		return {
			...base,
			...skipped,
			reason: 'major update; pass --include-major to take it',
			status: 'major-skipped',
		};
	}
	return { ...base, reason: 'no newer stable version in scope', status: 'not-changed' };
}
