// The question a run ends with when a person has to decide something: read from a line of its own in
// what the agent said, and kept beside the run, because the run's row has no room for the choices.

import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

import { readResultJson } from '../agent/result-marker.ts';
import { writeFileAtomic } from '../lib/atomicWrite.ts';
import { metadataPath } from '../metadata/paths.ts';
import { readOptional } from '../metadata/records/snapshot.ts';

const MARKER_LINE = /^[ \t]*AIDD_QUESTION:/gmu;

const runQuestion = z.object({
	// Choices that don't fit on buttons are as good as none: the person then writes an answer.
	choices: z.array(z.string().trim().min(1).max(80)).min(2).max(4).catch([]),
	question: z.string().trim().min(1).max(2000),
});

const answeredMark = z.object({ session: z.string().min(1) });

export type RunQuestion = z.infer<typeof runQuestion>;

function parse<T>(schema: z.ZodType<T>, json: string | undefined): T | undefined {
	if (json === undefined) return undefined;
	try {
		return schema.safeParse(JSON.parse(json)).data;
	} catch {
		return undefined;
	}
}

/** The text without its question lines, for a place that shows what the agent said in words. */
export function withoutQuestion(text: string): string {
	return [...text.matchAll(MARKER_LINE)].reduceRight((rest, { 0: marker, index }) => {
		const start = index + marker.length;
		const json = readResultJson(rest, start);
		const end = json === undefined ? start : rest.indexOf(json, start) + json.length;
		return rest.slice(0, index) + rest.slice(end);
	}, text);
}

/** The last question the text asks on a line of its own, or undefined when there is none. */
export function questionFromText(text: string): RunQuestion | undefined {
	return [...text.matchAll(MARKER_LINE)]
		.flatMap(
			(match) =>
				parse(runQuestion, readResultJson(text, match.index + match[0].length)) ?? [],
		)
		.at(-1);
}

function runFile(projectDir: string, runId: string, name: string): string {
	return metadataPath(projectDir, 'reports', 'evidence', 'runs', runId, name);
}

async function keep(path: string, value: object): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFileAtomic(path, `${JSON.stringify(value, null, '\t')}\n`);
}

export async function writeRunQuestion(
	projectDir: string,
	runId: string,
	question: RunQuestion,
): Promise<void> {
	await keep(runFile(projectDir, runId, 'question.json'), question);
}

/** What the run asked, or undefined when it left no question that can be read. */
export async function readRunQuestion(
	projectDir: string,
	runId: string,
): Promise<RunQuestion | undefined> {
	const stored = await readOptional(runFile(projectDir, runId, 'question.json'));
	return stored === null ? undefined : parse(runQuestion, stored.toString('utf8'));
}

/** Note that a person's answer went to another session, so the run doesn't wait anymore. */
export async function markRunAnswered(
	projectDir: string,
	runId: string,
	session: string,
): Promise<void> {
	const at = new Date().toISOString();
	await keep(runFile(projectDir, runId, 'answered.json'), { at, session });
}

/** The session the answer to a run's question went to, or undefined while nobody answered. */
export async function runAnsweredBy(
	projectDir: string,
	runId: string,
): Promise<string | undefined> {
	const stored = await readOptional(runFile(projectDir, runId, 'answered.json'));
	return stored === null ? undefined : parse(answeredMark, stored.toString('utf8'))?.session;
}
