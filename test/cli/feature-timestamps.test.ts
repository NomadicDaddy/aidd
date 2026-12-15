import { describe, expect, test } from 'bun:test';
import { validateFeatureContract } from 'aidd-shared/metadata/features';
import type { Feature } from 'aidd-shared/metadata/features';

import { evaluateFeatureValidation } from '../../shared/src/metadata/store/validation.ts';

// Agents typing a UTC time by hand have stamped records an hour or more ahead, on 2026-10-14, 10-15
// and 10-22. Validation time is passed in, so these need no clock.

const validatedAtMs = Date.parse('2026-10-31T12:00:00.000Z');

function featureWith(fields: Partial<Feature>): Feature {
	return {
		category: 'Core',
		dependencies: [],
		description: 'A feature',
		id: 'a-feature',
		passes: false,
		status: 'backlog',
		title: 'A feature',
		...fields,
	} as Feature;
}

function messages(fields: Partial<Feature>): string[] {
	return validateFeatureContract(featureWith(fields), validatedAtMs).map(
		(issue) => issue.message,
	);
}

describe('feature timestamps', () => {
	test.each(['createdAt', 'updatedAt', 'completedAt'] as const)(
		'a %s more than 10 minutes ahead names the field and its value',
		(field) => {
			const value = '2026-10-31T12:10:01.000Z';
			expect(messages({ [field]: value })).toEqual([`${field} '${value}' is in the future`]);
		},
	);

	test('10 minutes ahead is ordinary clock skew', () => {
		expect(messages({ updatedAt: '2026-10-31T12:10:00.000Z' })).toEqual([]);
	});

	test('a past stamp is fine', () => {
		expect(messages({ updatedAt: '2026-10-31T11:00:00.000Z' })).toEqual([]);
	});

	test('an offset is read as the time it means', () => {
		// 13:00 at UTC-5 is 18:00 UTC, six hours ahead; read as text it would look an hour ahead.
		expect(messages({ updatedAt: '2026-10-31T13:00:00-05:00' })).toHaveLength(1);
		// 06:00 at UTC-5 is 11:00 UTC, an hour behind.
		expect(messages({ updatedAt: '2026-10-31T06:00:00-05:00' })).toEqual([]);
	});

	test("an unparseable stamp on the project's own record is an issue naming it", () => {
		expect(messages({ createdAt: '2026-02-01T00:00:61.000Z' })).toEqual([
			"createdAt '2026-02-01T00:00:61.000Z' is not a valid timestamp",
		]);
	});

	test('a createdAt later than its updatedAt is an issue', () => {
		expect(
			messages({
				createdAt: '2026-10-20T00:00:00.000Z',
				updatedAt: '2026-10-19T00:00:00.000Z',
			}),
		).toEqual([
			"createdAt '2026-10-20T00:00:00.000Z' is later than updatedAt '2026-10-19T00:00:00.000Z'",
		]);
	});

	// createdAt dates the record and completedAt the work (owner decision A, #98408).
	test('a backfilled record may have its work completed before it was created', () => {
		expect(
			messages({
				completedAt: '2026-10-01T00:00:00.000Z',
				createdAt: '2026-10-10T13:09:39.000Z',
				updatedAt: '2026-10-10T13:09:39.000Z',
			}),
		).toEqual([]);
	});

	test('a date-only completedAt earlier the same day as createdAt passes', () => {
		expect(
			messages({
				completedAt: '2026-09-22',
				createdAt: '2026-09-22T17:27:43.781Z',
				updatedAt: '2026-10-20T11:48:53.731Z',
			}),
		).toEqual([]);
	});
});

describe('stamps on a template-owned record', () => {
	const template = { spernakit_version: '3.53.32' } as Partial<Feature>;
	const broken = {
		...template,
		createdAt: '2026-02-01T00:00:61.000Z',
		id: 'template-record',
		updatedAt: '2026-01-01T00:00:00.000Z',
	} as Partial<Feature>;
	const ordered = {
		...template,
		createdAt: '2026-02-01T00:00:00.000Z',
		id: 'template-ordered',
		updatedAt: '2026-01-01T00:00:00.000Z',
	} as Partial<Feature>;

	test('are never contract issues, so a derived app cannot fail for them', () => {
		expect(messages(broken)).toEqual([]);
		expect(messages(ordered)).toEqual([]);
	});

	test('are still issues when in the future', () => {
		expect(messages({ ...template, updatedAt: '2026-10-31T12:10:01.000Z' })).toHaveLength(1);
	});

	test('reach check-features as warnings, and the collection stays valid', async () => {
		const result = await evaluateFeatureValidation(
			[featureWith(broken), featureWith(ordered)],
			() => Promise.reject(Object.assign(new Error('no roadmap'), { code: 'ENOENT' })),
		);
		expect(result.issues).toEqual([]);
		expect(result.valid).toBe(true);
		expect(
			result.warnings
				?.filter(
					(warning) =>
						warning.message.includes('timestamp') ||
						warning.message.includes('later than'),
				)
				.map((warning) => [warning.id, warning.message]),
		).toEqual([
			['template-record', "createdAt '2026-02-01T00:00:61.000Z' is not a valid timestamp"],
			[
				'template-ordered',
				"createdAt '2026-02-01T00:00:00.000Z' is later than updatedAt '2026-01-01T00:00:00.000Z'",
			],
		]);
	});
});
