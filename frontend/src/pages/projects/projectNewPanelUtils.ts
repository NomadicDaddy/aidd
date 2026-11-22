import type { ProjectCreateSpecInput } from '../../api/types.ts';

export type SpecKind = 'none' | 'path' | 'text';

export const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

interface NormalizedAbsolutePath {
	flavor: 'posix' | 'windows';
	value: string;
}

function normalizeAbsolutePath(input: string): NormalizedAbsolutePath | null {
	const path = input.trim().replaceAll('\\', '/');
	const windowsDrive = /^([A-Za-z]:)\/(.*)$/u.exec(path);
	const isUnc = path.startsWith('//');
	const isPosix = !isUnc && path.startsWith('/');
	if (!windowsDrive && !isUnc && !isPosix) return null;

	const flavor = windowsDrive || isUnc ? 'windows' : 'posix';
	const prefix = windowsDrive ? windowsDrive[1]!.toLowerCase() : isUnc ? '//' : '/';
	const remainder = windowsDrive ? windowsDrive[2]! : path.slice(prefix.length);
	const segments: string[] = [];
	for (const segment of remainder.split('/')) {
		if (segment === '' || segment === '.') continue;
		if (segment === '..') {
			segments.pop();
			continue;
		}
		segments.push(flavor === 'windows' ? segment.toLowerCase() : segment);
	}
	const separator = prefix.endsWith('/') ? '' : '/';
	return { flavor, value: `${prefix}${separator}${segments.join('/')}` };
}

export function isAllowedSpecPath(applicationRoots: string[], candidate: string): boolean {
	const normalizedCandidate = normalizeAbsolutePath(candidate);
	if (!normalizedCandidate) return false;
	return applicationRoots.some((root) => {
		const normalizedRoot = normalizeAbsolutePath(root);
		if (!normalizedRoot || normalizedRoot.flavor !== normalizedCandidate.flavor) return false;
		const childPrefix = normalizedRoot.value.endsWith('/')
			? normalizedRoot.value
			: `${normalizedRoot.value}/`;
		return (
			normalizedCandidate.value === normalizedRoot.value ||
			normalizedCandidate.value.startsWith(childPrefix)
		);
	});
}

/**
 * Why a spec file path is refused, or null when it is empty or allowed. The same isAllowedSpecPath
 * decides this and whether Create is enabled, so the message and the disabled button cannot
 * disagree. This is a lexical containment check; the backend's assertAllowedPath also checks the
 * resolved physical path, so it can still refuse a path this accepts
 * (remediation-20261122-create-lane-says-why-the-spec-path-is-refused, Roger #62627).
 * @param applicationRoots The configured application roots.
 * @param candidate The path the user typed.
 * @returns The message for the Spec field, or null.
 */
export function specPathError(applicationRoots: string[], candidate: string): null | string {
	if (candidate.trim().length === 0 || isAllowedSpecPath(applicationRoots, candidate))
		return null;
	if (applicationRoots.length === 0)
		return 'No application root is configured, so a spec file cannot be used. Paste the text instead.';
	return `Use the full path to a file inside an application root: ${applicationRoots.join(', ')}.`;
}

/** What the create lane knows when it decides whether Create can run. */
export interface CreateLaneState {
	applicationRoots: string[];
	descriptionMissing: boolean;
	githubIncomplete: boolean;
	lane: 'fresh' | 'github' | 'template';
	name: string;
	root: string;
	specKind: SpecKind;
	specPath: string;
	specText: string;
	templateMissing: boolean;
}

type Blocker = readonly [label: string, blocks: (state: CreateLaneState) => boolean];

const pathTyped = (state: CreateLaneState): boolean =>
	state.specKind === 'path' && state.specPath.trim().length > 0;

// The checks Choose for me shares with Create: name, root and spec.
const BASE_BLOCKERS: readonly Blocker[] = [
	['a name', (state) => state.name.length === 0],
	['a valid name', (state) => state.name.length > 0 && !NAME_PATTERN.test(state.name)],
	['an application root (set one in Settings)', (state) => state.root === ''],
	['the spec text', (state) => state.specKind === 'text' && state.specText.trim().length === 0],
	['the spec file path', (state) => state.specKind === 'path' && !pathTyped(state)],
	[
		'a spec file inside an application root',
		(state) => pathTyped(state) && !isAllowedSpecPath(state.applicationRoots, state.specPath),
	],
];

const LANE_BLOCKERS: readonly Blocker[] = [
	['a template', (state) => state.lane === 'template' && state.templateMissing],
	['a GitHub repository', (state) => state.lane === 'github' && state.githubIncomplete],
	['a description (the template requires one)', (state) => state.descriptionMissing],
];

const failing = (rules: readonly Blocker[], state: CreateLaneState): string[] =>
	rules.filter(([, blocks]) => blocks(state)).map(([label]) => label);

/** The blockers Choose for me shares with Create: name, root and spec. */
export function baseCreateBlockers(state: CreateLaneState): string[] {
	return failing(BASE_BLOCKERS, state);
}

/**
 * Everything that keeps Create disabled, as the phrases "Create needs …" lists. The lane derives
 * its disabled state from this same list, so a disabled Create always says why (Phillip #62586,
 * Morticia's L-1 on aba02a39).
 * @param state The lane's current inputs.
 * @returns The missing items, empty when Create can run.
 */
export function createBlockers(state: CreateLaneState): string[] {
	return [...failing(BASE_BLOCKERS, state), ...failing(LANE_BLOCKERS, state)];
}

// Client-side mirror of the backend's parseGithubTemplateSource (shared/src/git/degit.ts),
// used only for name autofill and inline validation — the backend re-validates authoritatively.
// Accepts https://github.com/owner/repo, github.com/owner/repo, or owner/repo, each with an
// optional .git suffix, trailing slash, and #ref.
export function parseGithubSource(input: string): { name: string } | null {
	const trimmed = input.trim();
	if (trimmed.length === 0) return null;
	const hashIndex = trimmed.indexOf('#');
	const ref = hashIndex === -1 ? null : trimmed.slice(hashIndex + 1);
	let path = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
	if (
		ref !== null &&
		(ref.length === 0 || !/^[A-Za-z0-9._/-]+$/.test(ref) || ref.startsWith('-'))
	) {
		return null;
	}
	path = path.replace(/^https:\/\//i, '');
	if (/^github\.com\//i.test(path)) path = path.slice('github.com/'.length);
	path = path.replace(/\/+$/, '');
	const segments = path.split('/');
	if (segments.length !== 2) return null;
	const owner = segments[0] ?? '';
	let repo = segments[1] ?? '';
	if (repo.toLowerCase().endsWith('.git')) repo = repo.slice(0, -'.git'.length);
	if (!/^[A-Za-z0-9-]+$/.test(owner) || !NAME_PATTERN.test(repo)) return null;
	if (repo === '.' || repo === '..') return null;
	return { name: repo };
}

export function buildSpec(
	kind: SpecKind,
	text: string,
	pathValue: string,
): null | ProjectCreateSpecInput {
	if (kind === 'text') {
		const trimmed = text.trim();
		return trimmed.length === 0 ? null : { kind: 'text', value: text };
	}
	if (kind === 'path') {
		const trimmed = pathValue.trim();
		return trimmed.length === 0 ? null : { kind: 'path', value: trimmed };
	}
	return null;
}
