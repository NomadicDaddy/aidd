import { describe, expect, test } from 'bun:test';
import { validateFeatureContract } from 'aidd-shared/metadata/features';
import type { Feature } from 'aidd-shared/metadata/features';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// assignedTo is retired (Phillip #42024): every record belongs to its app's lead. The schema is
// passthrough, so the contract check is what keeps the field from coming back.

const validatedAtMs = Date.parse('2026-11-11T12:00:00.000Z');

function featureWith(fields: Record<string, unknown>): Feature {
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

function messages(fields: Record<string, unknown>): string[] {
	return validateFeatureContract(featureWith(fields), validatedAtMs).map(
		(issue) => issue.message,
	);
}

describe('retired feature fields', () => {
	test('a record carrying assignedTo is refused with the reason', () => {
		expect(messages({ assignedTo: 'carl' })).toEqual([
			"Retired field 'assignedTo': every record belongs to its app's lead, so a record has no owner of its own. Remove it from the record.",
		]);
	});

	test.each([null, '', ['carl']])('assignedTo is refused whatever its value (%p)', (value) => {
		expect(messages({ assignedTo: value })).toHaveLength(1);
	});

	test('a record without it raises nothing (control)', () => {
		expect(messages({})).toEqual([]);
	});

	test('other passthrough context fields stay valid', () => {
		expect(messages({ complexity: 'medium', tags: ['a'] })).toEqual([]);
	});

	test('the documented full sample is valid', () => {
		const sample = JSON.parse(
			readFileSync(
				join(import.meta.dir, '..', '..', 'docs', 'reference', 'sample-feature-full.json'),
				'utf8',
			),
		) as Feature;
		expect(validateFeatureContract(sample, validatedAtMs)).toEqual([]);
	});
});
