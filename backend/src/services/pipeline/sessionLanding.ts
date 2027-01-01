// "Land it" on a session's page: what stands in the way before anybody presses it, and the landing
// itself. The panel starts `aidd land` as a process of its own, the same command a person would type,
// so its checks, its lease and its journal are the only ones, and a panel that stops in the middle
// doesn't cut a landing short.

import type { SessionOutcome } from 'aidd-shared/pipeline/sessionOutcomeLabels';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { resolveExecutable } from 'aidd-shared/lib/executables';
import { type Feature, heldForReview } from 'aidd-shared/metadata/features';
import { activeRunIds } from 'aidd-shared/metadata/records/guards';
import { checkedOutRef, commitOf, isAncestor } from 'aidd-shared/runs/land-git';
import { type LandReport, parseLandReport } from 'aidd-shared/runs/land-report';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';
import { join } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { LandingStand, LandSessionRequest, SessionLanding } from '../../types.ts';
import type { PipelineSessionRow } from './types.ts';

import { HttpError } from '../errors.ts';
import { scrubSecrets } from '../secretScrubber.ts';
import { isActiveSessionStatus } from './helpers.ts';
import { sessionWork, type SessionWork, unsavedFiles } from './sessionWork.ts';
import { continuedElsewhere } from './workContinuation.ts';

const NOTHING_STANDS: LandingStand = {
	behind: false,
	busy: false,
	destination: null,
	taskOpen: false,
};

async function destinationOf(projectPath: string): Promise<LandingStand['destination']> {
	const ref = await checkedOutRef(projectPath);
	const tip = ref && (await commitOf(projectPath, ref));
	return ref && tip ? { ref, tip } : null;
}

/**
 * Whether a record still waits for this hold's landing.
 * @param pin The hold.
 * @returns The test for one record.
 */
export function parkedBy(pin: HeldRunPin): (feature: Feature) => boolean {
	return (feature) => heldForReview(feature)?.held.runId === pin.runId;
}

/**
 * Where the work stands towards the project: where it would land and what stands in the way, or
 * whether its task was closed when it landed.
 * @param projectPath The project.
 * @param work The session's held or landed work.
 * @param work.landedAt When it landed; null while it is held.
 * @param work.pin The hold.
 * @param features The project's records.
 * @returns The stand, for the page.
 */
export async function landingStand(
	projectPath: string,
	{ landedAt, pin }: SessionWork,
	features: readonly Feature[],
): Promise<LandingStand> {
	if (landedAt !== null) return { ...NOTHING_STANDS, taskOpen: features.some(parkedBy(pin)) };
	const destination = await destinationOf(projectPath);
	const onTop =
		destination === null || (await isAncestor(projectPath, destination.tip, pin.head));
	return {
		behind: onTop === false,
		busy: (await activeRunIds(projectPath)).length > 0,
		destination,
		taskOpen: false,
	};
}

function refused(refusal: SessionLanding['refusal'], detail = ''): SessionLanding {
	return { detail: scrubSecrets(detail), landed: false, refusal, taskOpen: false };
}

interface LandingInput {
	db: WebDatabase;
	outcome: null | SessionOutcome;
	request: LandSessionRequest;
	rootDir: string;
	session: PipelineSessionRow;
}

// What stands against a landing that `aidd land` itself doesn't ask about.
async function refusalBefore(
	{ db, outcome, session }: LandingInput,
	work: SessionWork,
): Promise<SessionLanding | undefined> {
	const elsewhere = await continuedElsewhere(db, session.id, work.pin);
	if (elsewhere !== undefined) return refused(elsewhere.refusal, elsewhere.detail);
	if (outcome?.kind === 'waits_for_decision') return refused('question', outcome.reason);
	const unsaved = await unsavedFiles(work);
	if (unsaved === undefined) return refused('failed', `${work.pin.dir} could not be read`);
	return unsaved.length > 0 ? refused('unsaved', unsaved.join(', ')) : undefined;
}

async function aiddLand(rootDir: string, args: string[]): Promise<LandReport> {
	const entrypoint = join(rootDir, 'cli', 'src', 'index.ts');
	const proc = Bun.spawn([resolveExecutable('bun'), entrypoint, 'land', ...args, '--json'], {
		cwd: rootDir,
		env: buildProjectCommandEnv(),
		stderr: 'pipe',
		stdin: 'ignore',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	const said = stderr.trim() || `aidd land ended with ${code} and no answer`;
	return parseLandReport(stdout) ?? { lines: [said], ok: false };
}

const told = ({ lines }: LandReport): string => scrubSecrets(lines.join('\n'));

// Land the shown version where the page said it would land. Nothing when it landed.
async function applyShown(
	rootDir: string,
	target: string[],
	{ destination, head }: LandSessionRequest,
): Promise<SessionLanding | undefined> {
	if (destination === null) return refused('detached');
	const expected = ['--expect-ref', `${destination.ref}=${destination.tip}`];
	const landing = await aiddLand(rootDir, [...target, '--apply', '--head', head, ...expected]);
	return landing.ok ? undefined : refused(landing.refusal ?? 'failed', told(landing));
}

async function closeTasks(
	rootDir: string,
	target: string[],
	head: string,
): Promise<SessionLanding> {
	const closing = await aiddLand(rootDir, [...target, '--complete', '--head', head]);
	return {
		detail: closing.ok ? '' : told(closing),
		landed: true,
		refusal: null,
		taskOpen: !closing.ok,
	};
}

/**
 * Land the version of a session's work that the page showed, then close its task. When it has landed
 * already, only the closing is left to do.
 * @param input The session, what the page showed, and where aidd stands.
 * @param input.db The database.
 * @param input.outcome What the session came to.
 * @param input.request The version and the destination the page showed.
 * @param input.rootDir aidd's own checkout.
 * @param input.session The session's row.
 * @returns Whether it landed, and why not or what is still open.
 */
export async function landSessionWork(input: LandingInput): Promise<SessionLanding> {
	const { db, request, rootDir, session } = input;
	if (isActiveSessionStatus(session.status)) return refused('session-open');
	const work = await sessionWork(db, session);
	if (work === undefined) throw new HttpError('This session holds no work to land', 409);
	if (work.pin.head !== request.head) return refused('work-moved');
	const target = ['--project-dir', session.projectPath, '--run', work.pin.runId];
	if (work.landedAt === null) {
		const refusal =
			(await refusalBefore(input, work)) ?? (await applyShown(rootDir, target, request));
		if (refusal !== undefined) return refusal;
	}
	return closeTasks(rootDir, target, request.head);
}
