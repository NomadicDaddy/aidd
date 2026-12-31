// Whether a look list says something about everything it has to, and whether the files it names are
// there. A list that fails is as good as none: aidd never repairs one or reads a gap in it as "met".

import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

import type { LookList } from './look-list.ts';

import { pathIsInside, physical } from '../git/owned-git-file.ts';
import { metadataPath } from '../metadata/paths.ts';
import { specParts } from '../metadata/records/spec-parts.ts';

/** What a list has to cover. */
export interface LookScope {
	/** The ids of the points sent back that this round answers; none in a first round. */
	points: readonly string[];
	projectDir: string;
	/** The records the held work completed. */
	records: readonly { id: string; spec: string }[];
}

// Numbers may start again at 1 later in a spec, so a record's criteria are compared as the whole
// sequence, in the spec's own order.
function criteriaProblems(list: LookList, { records }: LookScope): string[] {
	const known = new Set(records.map(({ id }) => id));
	const foreign = new Set(
		list.criteria.map(({ record }) => record).filter((id) => !known.has(id)),
	);
	const problems = [...foreign].map(
		(id) => `criteria of ${id}, which this work did not complete`,
	);
	for (const { id, spec } of records) {
		const wanted = specParts(spec)
			.criteria.map(({ number }) => number)
			.join(', ');
		const given = list.criteria
			.filter(({ record }) => record === id)
			.map(({ number }) => number)
			.join(', ');
		if (wanted !== given)
			problems.push(
				`the criteria of ${id} are ${wanted || 'none'}, the list has ${given || 'none'}`,
			);
	}
	return problems;
}

function pointProblems(list: LookList, { points }: LookScope): string[] {
	const given = list.answers.map(({ id }) => id);
	const missing = points.filter((id) => !given.includes(id));
	const foreign = given.filter((id) => !points.includes(id));
	const twice = given.filter((id, index) => given.indexOf(id) !== index);
	return [
		...missing.map((id) => `no answer to point ${id}`),
		...foreign.map((id) => `an answer to ${id}, which was not sent back`),
		...twice.map((id) => `more than one answer to point ${id}`),
	];
}

function namedFiles(list: LookList): string[] {
	const named = [
		...list.criteria.flatMap(({ pictures }) => pictures),
		...list.findings.flatMap(({ pictures }) => pictures),
		...list.answers.flatMap(({ evidence }) => evidence),
		...list.tests.map(({ log }) => log),
	];
	return [...new Set(named)];
}

/**
 * Why a file a list names can't be shown, or undefined when it can: it has to be a file that is
 * physically in the project's evidence folder, wherever a link in its path leads.
 * @param projectDir The project.
 * @param path The file, from the project root.
 */
export async function evidenceFileProblem(
	projectDir: string,
	path: string,
): Promise<string | undefined> {
	if (isAbsolute(path)) return `${path} is not written from the project root`;
	const evidence = physical(metadataPath(projectDir, 'reports', 'evidence'));
	const real = physical(resolve(projectDir, path));
	if (evidence === null || real === null) return `${path} does not exist`;
	if (real === evidence || !pathIsInside(evidence, real))
		return `${path} is not in .aidd/reports/evidence`;
	return (await stat(real)).isFile() ? undefined : `${path} is not a file`;
}

/** Everything that makes a list unusable for this work; empty when it can be shown. */
export async function lookListProblems(list: LookList, scope: LookScope): Promise<string[]> {
	const files = await Promise.all(
		namedFiles(list).map((path) => evidenceFileProblem(scope.projectDir, path)),
	);
	return [
		...criteriaProblems(list, scope),
		...pointProblems(list, scope),
		...files.filter((problem) => problem !== undefined),
	];
}
