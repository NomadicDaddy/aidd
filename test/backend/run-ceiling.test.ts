import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import {
	effectiveProjectRunCeiling,
	mayMutateProject,
} from '../../backend/src/services/run/launchMutation.ts';
import type { WebRunMode } from '../../backend/src/types.ts';

function makeCommands() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	return wrapWebDatabase(sqlite).commands;
}

// Each run queued here is later than the last. Admission is FIFO by startedAt, then id
// (runCeiling.ts), so two runs queued in the same millisecond were ordered by id: 'iso' before
// 'r1', and the lease test failed about 1 run in 8 (remediation-20261118-run-ceiling-lease-order-flake).
let lastQueuedAt = 0;
function nextQueuedAt(): number {
	lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);
	return lastQueuedAt;
}

function runValues(id: string, projectPath: string, overrides: Record<string, unknown> = {}) {
	return {
		backend: 'native',
		id,
		mode: 'coding',
		projectName: 'proj',
		projectPath,
		source: 'web',
		startedAt: nextQueuedAt(),
		...overrides,
	};
}

async function queueAndPromote(
	commands: ReturnType<typeof makeCommands>,
	input: {
		configured: number;
		id: string;
		isolated?: boolean;
		maxConcurrentRuns?: number;
		mode?: WebRunMode;
		occupied?: string[];
		projectPath?: string;
	},
) {
	await commands.insertQueuedRun({
		values: runValues(input.id, input.projectPath ?? '/proj/a', {
			// Isolation is read from the queued command, as the launcher records it.
			...(input.isolated === true ? { commandArgsJson: JSON.stringify(['--worktree']) } : {}),
			mode: input.mode ?? 'coding',
		}),
	});
	return commands.promoteOldestQueuedRun({
		admittedAt: Date.now(),
		dataDir: '/data',
		maxConcurrentRuns: input.maxConcurrentRuns ?? 10,
		maxConcurrentRunsPerProject: input.configured,
		occupiedCheckouts: input.occupied ?? [],
	});
}

describe('queued admission', () => {
	test('enforces the per-project ceiling even when the global pool has room', async () => {
		const commands = makeCommands();
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r1', isolated: true })).kind,
		).toBe('promoted');
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r2', isolated: true })).kind,
		).toBe('promoted');
		expect(
			await queueAndPromote(commands, { configured: 2, id: 'r3', isolated: true }),
		).toEqual({ kind: 'none' });
		expect(
			(
				await queueAndPromote(commands, {
					configured: 2,
					id: 'r4',
					isolated: true,
					projectPath: '/proj/b',
				})
			).kind,
		).toBe('promoted');
	});

	test('enforces the global ceiling across projects', async () => {
		const commands = makeCommands();
		expect(
			(await queueAndPromote(commands, { configured: 5, id: 'r1', maxConcurrentRuns: 1 }))
				.kind,
		).toBe('promoted');
		expect(
			await queueAndPromote(commands, {
				configured: 5,
				id: 'r2',
				maxConcurrentRuns: 1,
				projectPath: '/proj/b',
			}),
		).toEqual({ kind: 'none' });
	});
});

describe('mayMutateProject', () => {
	test('classifies the modes that write to the project checkout', () => {
		for (const mode of [
			'audit',
			'coding',
			'interview',
			'todo',
			'triumvirate',
			'validate',
		] as WebRunMode[]) {
			expect(mayMutateProject(mode, {})).toBe(true);
		}
		expect(mayMutateProject('director', {})).toBe(false);
	});

	test('treats a directive as write-capable unless it opted into the read-only contract', () => {
		expect(mayMutateProject('directive', {})).toBe(true);
		expect(mayMutateProject('directive', { directiveReadonly: false })).toBe(true);
		expect(mayMutateProject('directive', { directiveReadonly: true })).toBe(false);
	});
});

describe('effectiveProjectRunCeiling', () => {
	test('clamps a non-isolated mutating launch to a single run per project', () => {
		expect(effectiveProjectRunCeiling({ configured: 4, isolated: false, mutating: true })).toBe(
			1,
		);
	});

	test('keeps the configured ceiling for isolated and read-only launches', () => {
		expect(effectiveProjectRunCeiling({ configured: 4, isolated: true, mutating: true })).toBe(
			4,
		);
		expect(
			effectiveProjectRunCeiling({ configured: 4, isolated: false, mutating: false }),
		).toBe(4);
	});

	test('only ever tightens: a configured ceiling of zero stays zero', () => {
		expect(effectiveProjectRunCeiling({ configured: 0, isolated: false, mutating: true })).toBe(
			0,
		);
	});
});

describe('admission through the mutation clamp', () => {
	test('simultaneous non-isolated mutating launches admit exactly one', async () => {
		const commands = makeCommands();
		const results = await Promise.all([
			queueAndPromote(commands, { configured: 2, id: 'r1' }),
			queueAndPromote(commands, { configured: 2, id: 'r2' }),
		]);
		expect(results.filter((result) => result.kind === 'promoted')).toHaveLength(1);
		expect(results.filter((result) => result.kind === 'none')).toHaveLength(1);
	});

	test('worktree-isolated coding launches still reach the configured ceiling', async () => {
		const commands = makeCommands();
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r1', isolated: true })).kind,
		).toBe('promoted');
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r2', isolated: true })).kind,
		).toBe('promoted');
		expect(
			await queueAndPromote(commands, { configured: 2, id: 'r3', isolated: true }),
		).toEqual({ kind: 'none' });
	});

	test('read-only launches keep the configured concurrency', async () => {
		const commands = makeCommands();
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r1', mode: 'director' })).kind,
		).toBe('promoted');
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r2', mode: 'director' })).kind,
		).toBe('promoted');
	});

	test.each(['audit', 'validate'] as const)(
		'%s cannot join an active coding checkout',
		async (mode) => {
			const commands = makeCommands();
			expect((await queueAndPromote(commands, { configured: 2, id: 'coding' })).kind).toBe(
				'promoted',
			);
			expect(await queueAndPromote(commands, { configured: 2, id: 'second', mode })).toEqual({
				kind: 'none',
			});
		},
	);

	test('a mutating launch waits for a checkout that any other run still holds', async () => {
		const commands = makeCommands();
		expect(
			(await queueAndPromote(commands, { configured: 2, id: 'r1', mode: 'audit' })).kind,
		).toBe('promoted');
		expect(await queueAndPromote(commands, { configured: 2, id: 'r2' })).toEqual({
			kind: 'none',
		});
	});

	// A standalone CLI run takes no managed capacity and has no row until it ends, so the checkout
	// lease it holds is what admission reads (audit-orchestrator-concurrency-1793600780).
	test('a writer waits while another writer holds the checkout lease', async () => {
		const occupied = ['/proj/a'];
		const commands = makeCommands();
		expect(await queueAndPromote(commands, { configured: 2, id: 'r1', occupied })).toEqual({
			kind: 'none',
		});
		// An isolated writer waits too: its setup scaffolds into the project's checkout.
		const isolated = await queueAndPromote(commands, {
			configured: 5,
			id: 'iso',
			isolated: true,
			occupied,
		});
		expect(isolated).toEqual({ kind: 'none' });
		// Released: the writer that waited is admitted first.
		const released = await queueAndPromote(commands, { configured: 2, id: 'r2' });
		expect(released.kind === 'promoted' ? released.row.id : released.kind).toBe('r1');

		// A read-only run and another project's writer are still admitted.
		const others = makeCommands();
		const cases: { id: string; mode?: WebRunMode; projectPath?: string }[] = [
			{ id: 'ro', mode: 'director' },
			{ id: 'other', projectPath: '/proj/b' },
		];
		for (const other of cases) {
			const result = await queueAndPromote(others, { configured: 5, ...other, occupied });
			expect(result.kind === 'promoted' ? result.row.id : result.kind).toBe(other.id);
		}
	});

	// The orphan sweep spares a run with no heartbeat for a startup window measured from
	// startedAt. That was queue time, so a run that waited longer than the window was already
	// past it when admitted and could be failed before its first heartbeat.
	test('admission restarts the clock the startup grace window is measured from', async () => {
		const commands = makeCommands();
		const queuedAt = Date.now() - 10 * 60_000;
		await commands.insertQueuedRun({
			values: runValues('waited', '/proj/a', { startedAt: queuedAt }),
		});
		const admittedAt = Date.now();
		const promoted = await commands.promoteOldestQueuedRun({
			admittedAt,
			dataDir: '/data',
			maxConcurrentRuns: 10,
			maxConcurrentRunsPerProject: 10,
			occupiedCheckouts: [],
		});
		if (promoted.kind !== 'promoted') throw new Error('expected a promotion');
		expect(promoted.row.startedAt).toBe(admittedAt);
	});
});
