/**
 * Maturity waivers: the decisions an operator records against a maturity row, kept in
 * `.aidd/maturity.json`. A row is either not applicable (it leaves the applicable denominator,
 * keeping its reason) or deferred (it stays in the denominator, uncovered, keeping its decision).
 * `skip` stays the not-applicable list it always was, so files written before reasons existed keep
 * their meaning; a skip with no reason reads as one with no reason recorded.
 */
import { MATURITY_SKIP_FILE } from 'aidd-shared/metadata/maturity';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { join } from 'node:path';

import type { MaturityArtifactStatus, MaturityWaiverDto } from '../../types.ts';

import { readJsonOrNull } from '../fsHelpers.ts';

export interface MaturityWaiverFile {
	/** Deferred rows, by slug, each with its decision. */
	deferred: Record<string, string>;
	/** Reasons for not-applicable rows, by slug. */
	reasons: Record<string, string>;
	/** Not-applicable rows. */
	skip: string[];
}

export type MaturityWaiverState = 'applicable' | MaturityWaiverDto['kind'];

export interface MaturityWaiverChange {
	slug: string;
	state: MaturityWaiverState;
	/** The reason or decision; required for both waivers, absent when restoring. */
	text?: string;
}

function stringRecord(value: unknown): Record<string, string> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter(
			(entry): entry is [string, string] =>
				typeof entry[1] === 'string' && entry[1].trim() !== '',
		),
	);
}

/**
 * Reads whatever shape the file holds into the waiver file, dropping anything malformed.
 * @param raw The parsed JSON, or null when the file is absent or unreadable.
 * @returns The waiver file.
 */
export function parseMaturityWaiverFile(raw: unknown): MaturityWaiverFile {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		return { deferred: {}, reasons: {}, skip: [] };
	}
	const fields = raw as Record<string, unknown>;
	const skip = Array.isArray(fields.skip)
		? [...new Set(fields.skip.filter((s): s is string => typeof s === 'string' && s !== ''))]
		: [];
	return { deferred: stringRecord(fields.deferred), reasons: stringRecord(fields.reasons), skip };
}

/**
 * Each waived slug's one waiver. The write never stores a slug in both lists; for a hand edit that
 * does, not applicable wins, since that is the list the file has always meant.
 * @param file The waiver file.
 * @returns The waivers by slug.
 */
export function waiversBySlug(file: MaturityWaiverFile): Map<string, MaturityWaiverDto> {
	const waivers = new Map<string, MaturityWaiverDto>();
	for (const [slug, decision] of Object.entries(file.deferred)) {
		waivers.set(slug, { kind: 'deferred', text: decision });
	}
	for (const slug of file.skip) {
		waivers.set(slug, { kind: 'not_applicable', text: file.reasons[slug] ?? null });
	}
	return waivers;
}

const AUDIT_SLUG_PREFIX = 'audit:';

/**
 * Every key the file may hold a slug's waiver under. An audit row is read under its `audit:` slug
 * or its bare name (auditWaiver), so a change to it clears both; any other slug is its own key.
 * @param slug The slug being changed.
 * @returns The keys to clear.
 */
function waiverKeys(slug: string): ReadonlySet<string> {
	return slug.startsWith(AUDIT_SLUG_PREFIX)
		? new Set([slug, slug.slice(AUDIT_SLUG_PREFIX.length)])
		: new Set([slug]);
}

function withoutKeys(
	record: Record<string, string>,
	keys: ReadonlySet<string>,
): Record<string, string> {
	return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key)));
}

/**
 * The file after one slug's change: the slug leaves both lists (an audit's bare name with it), then
 * joins the one its state names.
 * @param file The waiver file as read.
 * @param change The slug, its new state and, for a waiver, its text.
 * @returns The new waiver file.
 */
export function applyMaturityWaiverChange(
	file: MaturityWaiverFile,
	change: MaturityWaiverChange,
): MaturityWaiverFile {
	const keys = waiverKeys(change.slug);
	const reasons = withoutKeys(file.reasons, keys);
	const deferred = withoutKeys(file.deferred, keys);
	const skip = file.skip.filter((slug) => !keys.has(slug));
	const text = change.text?.trim() ?? '';
	if (change.state !== 'applicable' && text === '') {
		throw new Error('A waiver needs its reason or decision.');
	}
	if (change.state === 'not_applicable') {
		return {
			deferred,
			reasons: { ...reasons, [change.slug]: text },
			skip: [...skip, change.slug],
		};
	}
	if (change.state === 'deferred') {
		return { deferred: { ...deferred, [change.slug]: text }, reasons, skip };
	}
	return { deferred, reasons, skip };
}

export function maturityWaiverFilePath(projectDir: string): string {
	return join(metadataPath(projectDir), MATURITY_SKIP_FILE);
}

export async function readMaturityWaiverFile(projectDir: string): Promise<MaturityWaiverFile> {
	return parseMaturityWaiverFile(
		await readJsonOrNull<unknown>(maturityWaiverFilePath(projectDir)),
	);
}

export async function loadMaturityWaivers(
	projectDir: string,
): Promise<Map<string, MaturityWaiverDto>> {
	return waiversBySlug(await readMaturityWaiverFile(projectDir));
}

/**
 * A row's status once its waiver is applied. A waiver stands over whatever evidence the row has: a
 * deferred row whose report later arrives stays deferred, still showing its dates, until the
 * operator restores it, so the decision never silently lapses.
 * @param waiver The row's waiver, if any.
 * @param status The status its evidence gives.
 * @returns The status to count.
 */
export function waivedStatus(
	waiver: MaturityWaiverDto | undefined,
	status: MaturityArtifactStatus,
): MaturityArtifactStatus {
	if (waiver?.kind === 'not_applicable') return 'skipped';
	if (waiver?.kind === 'deferred') return 'deferred';
	return status;
}

/**
 * An audit row's waiver, under its `audit:` slug or the bare audit name the file has also accepted.
 * @param waivers The waivers by slug.
 * @param auditName The audit's name.
 * @returns The waiver, or undefined.
 */
export function auditWaiver(
	waivers: ReadonlyMap<string, MaturityWaiverDto>,
	auditName: string,
): MaturityWaiverDto | undefined {
	return waivers.get(`${AUDIT_SLUG_PREFIX}${auditName}`) ?? waivers.get(auditName);
}
