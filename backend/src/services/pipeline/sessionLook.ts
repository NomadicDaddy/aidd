// What a person looks at once a session's work is held, and after it has landed: the list its last
// step left for exactly this version, the tasks it completed, and what git says of the held copy.

import type { Feature } from 'aidd-shared/metadata/features';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { aiCoAuthors } from 'aidd-shared/runs/co-authors';
import { landCommand } from 'aidd-shared/runs/land-command';
import { evidenceFileProblem, namedFiles } from 'aidd-shared/runs/look-list-check';
import { readLook, type SavedLook } from 'aidd-shared/runs/look-list-file';
import { eq } from 'drizzle-orm';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionLook, SessionEvidence } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { pipelineSessions } from '../../db/schema.ts';
import { HttpError } from '../errors.ts';
import { imageMediaTypeForPath } from '../project/codeViewImages.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { landingStand, parkedBy } from './sessionLanding.ts';
import { sessionQuestion } from './sessionQuestion.ts';
import { newestRound, sessionWork, type SessionWork, unsavedFiles } from './sessionWork.ts';

const MAX_PICTURE_BYTES = 12 * 1024 * 1024;
/** Of a longer log, the end is shown: that's where the result stands. */
const MAX_LOG_CHARS = 200_000;

function completedBy(work: SessionWork, look: SavedLook | undefined): (one: Feature) => boolean {
	const listed = new Set(look?.list?.criteria.map(({ record }) => record));
	const parked = parkedBy(work.pin);
	return (feature) => listed.has(feature.directory ?? feature.id) || parked(feature);
}

type Listed = Pick<
	PipelineSessionLook,
	'aiCoAuthors' | 'list' | 'madeAt' | 'problems' | 'recordChanges'
>;

// A round that made no commit, or that failed, stands at the same version as the one before, whose
// answers are to other points.
function ownList({ list, session: madeFor }: SavedLook, session: string): SavedLook['list'] {
	return list && (madeFor === session ? list : { ...list, answers: [] });
}

async function listed(
	{ id, projectPath }: PipelineSessionRow,
	{ base, head }: HeldRunPin,
	look: SavedLook | undefined,
): Promise<Listed> {
	if (look === undefined) {
		// The last step never ran, so nobody has read the commits yet.
		const credited = (await aiCoAuthors(projectPath, base, head)) ?? null;
		return { aiCoAuthors: credited, list: null, madeAt: null, problems: [], recordChanges: [] };
	}
	const { madeAt, problems = [], recordChanges } = look;
	const list = ownList(look, id) ?? null;
	return { aiCoAuthors: look.aiCoAuthors, list, madeAt, problems, recordChanges };
}

// The newest round, for an older one's page to lead to. One that was cleaned out of the database has no
// page, so the older one stays.
async function continuation(
	db: WebDatabase,
	session: string,
	pin: HeldRunPin,
): Promise<null | string> {
	const newest = newestRound(pin);
	if (newest === undefined || newest === session) return null;
	const [row] = await db
		.select({ id: pipelineSessions.id })
		.from(pipelineSessions)
		.where(eq(pipelineSessions.id, newest));
	return row?.id ?? null;
}

/**
 * The page of a session's held or landed work.
 * @param db The database.
 * @param session The session's row.
 * @returns Null for a session that is still going or holds nothing.
 */
export async function sessionLook(
	db: WebDatabase,
	session: PipelineSessionRow,
): Promise<null | PipelineSessionLook> {
	const work = await sessionWork(db, session);
	if (work === undefined) return null;
	const { projectPath } = session;
	const { landedAt, pin } = work;
	const look = await readLook(projectPath, pin);
	const features = await new FileAiddStore(projectPath).listFeatures({ includeAudit: true });
	const closes = parkedBy(pin);
	return {
		...(await listed(session, pin, look)),
		...(await landingStand(projectPath, work, features)),
		branch: pin.branch,
		command: landedAt === null ? landCommand(projectPath, pin.runId) : null,
		continuedBy: await continuation(db, session.id, pin),
		dir: pin.dir,
		head: pin.head,
		landedAt,
		question: landedAt === null ? await sessionQuestion(db, session) : null,
		records: features.filter(completedBy(work, look)).map((feature) => ({
			closes: closes(feature),
			description: feature.description ?? '',
			id: feature.directory ?? feature.id,
			title: feature.title ?? feature.id,
		})),
		unsaved: (await unsavedFiles(work)) ?? [],
	};
}

// The log as text. Bytes that aren't UTF-8 make it no text, rather than a page of stand-ins.
async function readLog(path: string, real: string): Promise<string> {
	const bytes = await readFile(real);
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		if (!text.includes('\0')) return text;
	} catch {
		// Refused below, like a file with a zero byte.
	}
	throw new HttpError(`${path} is not a text file`, 415);
}

async function readEvidence(path: string, real: string): Promise<SessionEvidence> {
	const mediaType = imageMediaTypeForPath(path);
	if (mediaType === null) {
		const text = scrubSecrets(await readLog(path, real));
		return {
			content: text.slice(-MAX_LOG_CHARS),
			kind: 'text',
			truncated: text.length > MAX_LOG_CHARS,
		};
	}
	const { size } = await stat(real);
	if (size > MAX_PICTURE_BYTES) throw new HttpError(`${path} is too large to show`, 413);
	const picture = (await readFile(real)).toString('base64');
	return { content: `data:${mediaType};base64,${picture}`, kind: 'picture', truncated: false };
}

/**
 * A picture or log the session's list names. No other file is ever served, and one that has since
 * gone, or that a link leads out of the evidence folder, isn't either.
 * @param db The database.
 * @param session The session's row.
 * @param path The file as the list names it.
 * @returns The picture as a data URL, or the end of the log.
 */
export async function sessionEvidence(
	db: WebDatabase,
	session: PipelineSessionRow,
	path: string,
): Promise<SessionEvidence> {
	const work = await sessionWork(db, session);
	const look = work && (await readLook(session.projectPath, work.pin));
	if (look?.list === undefined || !namedFiles(look.list).includes(path))
		throw new HttpError(`This session's list names no file ${path}`, 404);
	const problem = await evidenceFileProblem(session.projectPath, path);
	if (problem !== undefined) throw new HttpError(problem, 404);
	return readEvidence(path, resolve(session.projectPath, path));
}
