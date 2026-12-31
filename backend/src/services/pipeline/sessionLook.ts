// What a person looks at once a session's work is held, and after it has landed: the list its last
// step left for exactly this version, the tasks it completed, and what git says of the held copy.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { gitOutput } from 'aidd-shared/lib/gitOutput';
import { type Feature, heldForReview } from 'aidd-shared/metadata/features';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { aiCoAuthors } from 'aidd-shared/runs/co-authors';
import { sourceChanges } from 'aidd-shared/runs/held-branch';
import { readLandings } from 'aidd-shared/runs/held-runs';
import { heldWorktrees } from 'aidd-shared/runs/held-session';
import { landCommand } from 'aidd-shared/runs/land-command';
import { evidenceFileProblem, namedFiles } from 'aidd-shared/runs/look-list-check';
import { readLook, type SavedLook } from 'aidd-shared/runs/look-list-file';
import { eq } from 'drizzle-orm';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { PipelineSessionLook, SessionEvidence } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { runs } from '../../db/schema.ts';
import { HttpError } from '../errors.ts';
import { imageMediaTypeForPath } from '../project/codeViewImages.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { isActiveSessionStatus } from './helpers.ts';

const MAX_PICTURE_BYTES = 12 * 1024 * 1024;
/** Of a longer log, the end is shown: that's where the result stands. */
const MAX_LOG_CHARS = 200_000;

interface SessionWork {
	landedAt: null | string;
	pin: HeldRunPin;
}

// The landing is read first: a landed hold's pin may still be there until its cleanup is done.
async function sessionWork(
	db: WebDatabase,
	{ hold, id, projectPath, status }: PipelineSessionRow,
): Promise<SessionWork | undefined> {
	if (hold === null || isActiveSessionStatus(status)) return undefined;
	const own = await db.select({ id: runs.id }).from(runs).where(eq(runs.pipelineSessionId, id));
	const ids = new Set(own.map((run) => run.id));
	const landing = (await readLandings(projectPath)).find(({ runId }) => ids.has(runId));
	if (landing?.pin !== undefined) return { landedAt: landing.at, pin: landing.pin };
	const pin = (await heldWorktrees(projectPath)).find(({ runId }) => ids.has(runId));
	return pin === undefined ? undefined : { landedAt: null, pin };
}

function completedBy(work: SessionWork, look: SavedLook | undefined): (one: Feature) => boolean {
	const listed = new Set(look?.list?.criteria.map(({ record }) => record));
	return (feature) =>
		listed.has(feature.directory ?? feature.id) ||
		heldForReview(feature)?.held.runId === work.pin.runId;
}

// Files the last run left uncommitted. Landed work has no copy left, and one that can't be read has
// nothing to name. A page only reads: git must not refresh the copy's index, which would lock it.
async function unsavedFiles({ landedAt, pin }: SessionWork): Promise<string[]> {
	if (landedAt !== null) return [];
	const args = ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal'];
	const status = await gitOutput(pin.dir, args);
	return status === undefined ? [] : sourceChanges(status).map((line) => line.slice(3));
}

type Listed = Pick<
	PipelineSessionLook,
	'aiCoAuthors' | 'list' | 'madeAt' | 'problems' | 'recordChanges'
>;

async function listed(
	projectPath: string,
	{ base, head }: HeldRunPin,
	look: SavedLook | undefined,
): Promise<Listed> {
	if (look === undefined) {
		// The last step never ran, so nobody has read the commits yet.
		const credited = (await aiCoAuthors(projectPath, base, head)) ?? null;
		return { aiCoAuthors: credited, list: null, madeAt: null, problems: [], recordChanges: [] };
	}
	const { list = null, madeAt, problems = [], recordChanges } = look;
	return { aiCoAuthors: look.aiCoAuthors, list, madeAt, problems, recordChanges };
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
	return {
		...(await listed(projectPath, pin, look)),
		branch: pin.branch,
		command: landedAt === null ? landCommand(projectPath, pin.runId) : null,
		dir: pin.dir,
		head: pin.head,
		landedAt,
		records: features
			.filter(completedBy(work, look))
			.map(({ description = '', directory, id, title = id }) => ({
				description,
				id: directory ?? id,
				title,
			})),
		unsaved: await unsavedFiles(work),
	};
}

async function readEvidence(path: string, real: string): Promise<SessionEvidence> {
	const mediaType = imageMediaTypeForPath(path);
	if (mediaType === null) {
		const text = scrubSecrets(await readFile(real, 'utf8'));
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
