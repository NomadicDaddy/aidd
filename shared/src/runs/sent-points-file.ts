// Where the points a person sent back are kept: beside the lists of that work, one file for each
// round, named by the session that works on it. Its steps read the points from there, and the page
// shows the person's own words again beside what became of them.

import { mkdir, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { writeFileAtomic } from '../lib/atomicWrite.ts';
import { metadataPath } from '../metadata/paths.ts';
import { readOptional } from '../metadata/records/snapshot.ts';
import { sentRound, type SentRound } from './sent-points.ts';

function sentPath(
	projectDir: string,
	{ heldRun, session }: Pick<SentRound, 'heldRun' | 'session'>,
): string {
	const name = `${session}.json`;
	return metadataPath(projectDir, 'reports', 'evidence', 'runs', heldRun, 'sent', name);
}

/**
 * Keep what was sent, before anything works on it.
 * @param projectDir - The project.
 * @param round - The points and the session they go to.
 */
export async function writeSentRound(projectDir: string, round: SentRound): Promise<void> {
	const path = sentPath(projectDir, round);
	await mkdir(dirname(path), { recursive: true });
	await writeFileAtomic(path, `${JSON.stringify(sentRound.parse(round), null, '\t')}\n`);
}

/**
 * What was sent to a session, or undefined when nothing was. A file that can't be read throws: a run
 * must not go on as if the person had written nothing.
 * @param projectDir - The project.
 * @param key - The held run and the session.
 */
export async function readSentRound(
	projectDir: string,
	key: Pick<SentRound, 'heldRun' | 'session'>,
): Promise<SentRound | undefined> {
	const stored = await readOptional(sentPath(projectDir, key));
	return stored === null ? undefined : sentRound.parse(JSON.parse(stored.toString('utf8')));
}

/**
 * The answer a session went on with although nothing was held. No hold names that session, so the
 * kept rounds are searched.
 * @param projectDir - The project.
 * @param session - The session that got the answer.
 * @returns Undefined when there is none; a round on held work is never returned.
 */
export async function readAnswerRound(
	projectDir: string,
	session: string,
): Promise<SentRound | undefined> {
	const kept = metadataPath(projectDir, 'reports', 'evidence', 'runs');
	for (const heldRun of await readdir(kept).catch(() => [])) {
		const round = await readSentRound(projectDir, { heldRun, session });
		if (round !== undefined) return round.head === undefined ? round : undefined;
	}
	return undefined;
}
