import { describe, expect, test } from 'bun:test';

import type { Feature } from 'aidd-shared/metadata/features/types';

import {
	heldRecord,
	isParkedByHold,
	recordAsHeldStepSees,
} from '../../cli/src/orchestrator/run/held-record.ts';

// The reason a held record shows in its details. A record held by a session's step names no land
// command while the session may still add to the hold; a lone held run's record names its own.

const record = { id: 'one', passes: true, status: 'completed', title: 'One' } as Feature;
const pin = {
	base: 'b'.repeat(40),
	branch: 'aidd/run-r1',
	dir: 'D:/wt/r1',
	guarded: [],
	head: 'h'.repeat(40),
	runId: 'r1',
};
const at = '2026-12-19T00:00:00.000Z';

describe("a held record's reason", () => {
	test('a lone held run says how to land it', () => {
		const reason = heldRecord(record, pin, at).blockingContext?.reason;
		expect(reason).toContain('land it with aidd land');
		expect(reason).toContain('complete it with aidd land --complete');
	});

	test("a session's held step names no land command and points to the session report", () => {
		const reason = heldRecord(record, { ...pin, session: 'pipe_1' }, at).blockingContext
			?.reason;
		expect(reason).not.toContain('aidd land');
		expect(reason).toContain('pipeline session pipe_1');
		expect(reason).toContain('the command its report gives');
	});
});

describe('a held record is parked as blocked, and aidd land still finds it', () => {
	test('it is blocked held-for-review, with a waitsOn naming its branch', () => {
		const held = heldRecord(record, pin, at);
		expect(held).toMatchObject({ passes: false, status: 'blocked' });
		expect(held.blockingContext).toMatchObject({ kind: 'held-for-review' });
		expect(held.blockingContext?.waitsOn).toContain('`aidd land` of branch aidd/run-r1');
	});

	test('a statement that nothing shipped is kept aside and given back to a later step', () => {
		const held = heldRecord({ ...record, shipsNothing: 'only tests' }, pin, at);
		expect(held.shipsNothing).toBeUndefined();
		const path = 'features/one/feature.json';
		const seen = recordAsHeldStepSees(path, Buffer.from(JSON.stringify(held)), 'r1');
		expect(JSON.parse(seen.toString())).toMatchObject({
			shipsNothing: 'only tests',
			status: 'completed',
		});
	});

	test('the hold recognises the record it parked by its run, not by its status', () => {
		const held = Buffer.from(JSON.stringify(heldRecord(record, pin, at)));
		expect(isParkedByHold('.aidd/features/one/feature.json', held, 'r1')).toBe(false);
		expect(isParkedByHold('features/one/feature.json', held, 'r1')).toBe(true);
		expect(isParkedByHold('features/one/feature.json', held, 'r2')).toBe(false);
	});
});
