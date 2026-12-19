import { describe, expect, test } from 'bun:test';

import type { Feature } from 'aidd-shared/metadata/features/types';

import { heldRecord } from '../../cli/src/orchestrator/run/held-record.ts';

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
	});

	test("a session's held step names no land command and points to the session report", () => {
		const reason = heldRecord(record, { ...pin, session: 'pipe_1' }, at).blockingContext
			?.reason;
		expect(reason).not.toContain('aidd land');
		expect(reason).toContain('pipeline session pipe_1');
		expect(reason).toContain('the command its report gives');
	});
});
