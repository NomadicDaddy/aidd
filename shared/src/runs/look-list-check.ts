// Whether a look list says something about everything it has to, and whether the files it names are
// there. A list that fails is as good as none: aidd never repairs one or reads a gap in it as "met".

import { open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

import type { LookList } from './look-list.ts';

import { pathIsInside, physical } from '../git/owned-git-file.ts';
import { metadataPath } from '../metadata/paths.ts';
import { specParts } from '../metadata/records/spec-parts.ts';

/** What a list has to cover. */
export interface LookScope {
	/** The ids of the other records the work changed. */
	changed: readonly string[];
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
	const order = records.map(({ id }) => id);
	const places = list.criteria.map(({ record }) => order.indexOf(record));
	const inOrder = places.every((place, at) => at === 0 || place >= (places[at - 1] ?? 0));
	return problems.length > 0 || inOrder ? problems : ['the records are not in the order given'];
}

interface Gaps {
	foreign: string[];
	missing: string[];
	twice: string[];
}

// Where `given` is not every id of `wanted` exactly once.
function gaps(wanted: readonly string[], given: readonly string[]): Gaps {
	return {
		foreign: given.filter((id) => !wanted.includes(id)),
		missing: wanted.filter((id) => !given.includes(id)),
		twice: given.filter((id, index) => given.indexOf(id) !== index),
	};
}

function pointProblems(list: LookList, { points }: LookScope): string[] {
	const given = list.answers.map(({ id }) => id);
	const { foreign, missing, twice } = gaps(points, given);
	return [
		...missing.map((id) => `no answer to point ${id}`),
		...foreign.map((id) => `an answer to ${id}, which was not sent back`),
		...twice.map((id) => `more than one answer to point ${id}`),
	];
}

function noteProblems(list: LookList, { changed }: LookScope): string[] {
	const given = list.recordNotes.map(({ record }) => record);
	const { foreign, missing, twice } = gaps(changed, given);
	return [
		...missing.map((id) => `no reason for the change to ${id}`),
		...foreign.map((id) => `a reason for ${id}, which this work did not change`),
		...twice.map((id) => `more than one reason for ${id}`),
	];
}

// A person's answer finds its point by the finding's title, and a log stands under its test's name.
function repeatProblems({ findings, tests }: LookList): string[] {
	const repeated = (names: string[]): string[] => gaps(names, names).twice;
	return [
		...repeated(findings.map(({ title }) => title)).map(
			(title) => `two findings are called "${title}"`,
		),
		...repeated(tests.map(({ name }) => name)).map((name) => `two tests are called "${name}"`),
	];
}

/** Every picture and log a list names, once. */
export function namedFiles(list: LookList): string[] {
	const named = [
		...list.criteria.flatMap(({ pictures }) => pictures),
		...list.findings.flatMap(({ pictures }) => pictures),
		...list.answers.flatMap(({ evidence }) => evidence),
		...list.tests.flatMap(({ log }) => log ?? []),
	];
	return [...new Set(named)];
}

// The project's evidence folder, physically; null when it isn't there or a link leads it out of the
// project's own metadata folder.
function evidenceRoot(projectDir: string): null | string {
	const metadata = physical(metadataPath(projectDir));
	const evidence = physical(metadataPath(projectDir, 'reports', 'evidence'));
	if (metadata === null || evidence === null) return null;
	return evidence !== metadata && pathIsInside(metadata, evidence) ? evidence : null;
}

async function readingProblem(path: string, real: string): Promise<string | undefined> {
	const isFile = async (): Promise<boolean> => {
		await using file = await open(real, 'r');
		return (await file.stat()).isFile();
	};
	return (await isFile().catch(() => false)) ? undefined : `${path} can't be read as a file`;
}

/**
 * Why a file a list names can't be shown, or undefined when it can: it has to be a readable file
 * that is physically in the project's evidence folder, wherever a link in its path leads.
 * @param projectDir The project.
 * @param path The file, from the project root.
 */
export async function evidenceFileProblem(
	projectDir: string,
	path: string,
): Promise<string | undefined> {
	if (isAbsolute(path)) return `${path} is not written from the project root`;
	const real = physical(resolve(projectDir, path));
	if (real === null) return `${path} does not exist`;
	const evidence = evidenceRoot(projectDir);
	if (evidence === null || real === evidence || !pathIsInside(evidence, real))
		return `${path} is not in .aidd/reports/evidence`;
	return readingProblem(path, real);
}

/** Everything that makes a list unusable for this work; empty when it can be shown. */
export async function lookListProblems(list: LookList, scope: LookScope): Promise<string[]> {
	const files = await Promise.all(
		namedFiles(list).map((path) => evidenceFileProblem(scope.projectDir, path)),
	);
	return [
		...criteriaProblems(list, scope),
		...pointProblems(list, scope),
		...noteProblems(list, scope),
		...repeatProblems(list),
		...files.filter((problem) => problem !== undefined),
	];
}
