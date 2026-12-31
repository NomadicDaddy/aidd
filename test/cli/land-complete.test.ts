import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'bun:test';

import { runLandCommand } from '../../cli/src/commands/land.ts';
import { completeLanded } from '../../cli/src/orchestrator/land/land-complete.ts';
import { acquireCheckoutLease } from '../../shared/src/metadata/checkout-leases.ts';
import { parseLandReport } from '../../shared/src/runs/land-report.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	aidd,
	land,
	publishing,
	type Publishing,
	put,
	RECORD,
} from './_helpers/publishing-fixture.ts';

const ROADMAP = {
	features: { one: { dependencies: [], milestone: 'v1.0' } },
	milestones: { 'v1.0': { priority: 1 } },
};

const json = (value: unknown): string => `${JSON.stringify(value, null, '\t')}\n`;

// A held run whose record waits for the landing, in a project whose metadata git leaves alone.
async function withHeld(body: (fixture: Publishing) => Promise<void>): Promise<void> {
	const fixture = await publishing('held1');
	try {
		await fixture.publish();
		await put(fixture.projectDir, 'roadmap.json', json(ROADMAP));
		await body(fixture);
	} finally {
		await removeTempTree(fixture.root);
	}
}

async function record({ projectDir }: Publishing): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(aidd(projectDir, RECORD), 'utf8')) as Record<string, unknown>;
}

const complete = ({ pin, projectDir }: Publishing, expectHead = pin.head) =>
	completeLanded({ expectHead, projectDir, runId: pin.runId });

/** What `aidd land --json` prints for these arguments. */
async function answered(argv: string[]) {
	const printed: string[] = [];
	const { log } = console;
	console.log = (line: string) => printed.push(line);
	try {
		const code = await runLandCommand([...argv, '--json']);
		return { code, report: parseLandReport(printed.join('\n')) };
	} finally {
		console.log = log;
	}
}

describe('completing the records of landed work', () => {
	test('closes each with the landed commit, once', async () => {
		await withHeld(async (fixture) => {
			const { pin } = fixture;
			expect((await land(fixture)).ok).toBe(true);
			expect(await complete(fixture)).toEqual({ lines: ['completed one'], ok: true });
			const done = await record(fixture);
			expect(done).toMatchObject({ passes: true, status: 'completed' });
			expect(done['blockingContext']).toBeUndefined();
			expect(String(done['notes'])).toContain(`completed in ${pin.head}`);
			const again = await complete(fixture);
			expect(again.lines).toEqual(['no record of held run held1 is open']);
			expect(await record(fixture)).toEqual(done);
		});
	});

	test('waits for the landing, and for exactly that one', async () => {
		await withHeld(async (fixture) => {
			const before = await record(fixture);
			expect((await complete(fixture)).lines[0]).toContain('has not landed');
			expect((await land(fixture)).ok).toBe(true);
			expect((await complete(fixture, 'f'.repeat(40))).ok).toBe(false);
			expect(await record(fixture)).toEqual(before);
		});
	});

	test('says which record is still open, and finishes it the next time', async () => {
		await withHeld(async (fixture) => {
			const { projectDir } = fixture;
			expect((await land(fixture)).ok).toBe(true);
			const held = await record(fixture);
			const owed = { acceptor: 'P', commits: ['a'], gate: 'g', owed: 'a look' };
			const text = json({ ...held, acceptanceContext: owed });
			await put(projectDir, RECORD, text);
			const refused = await complete(fixture);
			expect(refused.ok).toBe(false);
			expect(refused.lines.join()).toContain('one is still open');
			expect(await readFile(aidd(projectDir, RECORD), 'utf8')).toBe(text);
			await put(projectDir, RECORD, json(held));
			expect((await complete(fixture)).ok).toBe(true);
		});
	});
});

describe('records of other holds', () => {
	test('every record of this hold is completed, and one another run has parked since is left', async () => {
		await withHeld(async (fixture) => {
			const { projectDir } = fixture;
			expect((await land(fixture)).ok).toBe(true);
			const held = await record(fixture);
			const context = held['blockingContext'] as { held: object };
			const parkedBy = (id: string, runId: string) =>
				json({
					...held,
					blockingContext: { ...context, held: { ...context.held, runId } },
					id,
				});
			const mine = 'features/two/feature.json';
			const other = 'features/three/feature.json';
			const names = ['one', 'two', 'three'];
			const entry = { dependencies: [], milestone: 'v1.0' };
			const features = Object.fromEntries(names.map((name) => [name, entry]));
			await put(projectDir, 'roadmap.json', json({ ...ROADMAP, features }));
			await put(projectDir, mine, parkedBy('two', 'held1'));
			await put(projectDir, other, parkedBy('three', 'held2'));
			const { lines, ok } = await complete(fixture);
			expect(ok).toBe(true);
			expect([...lines].sort()).toEqual(['completed one', 'completed two']);
			expect(await readFile(aidd(projectDir, other), 'utf8')).toBe(
				parkedBy('three', 'held2'),
			);
		});
	});
});

describe('aidd land --json', () => {
	test('answers in one line, and names why nothing landed', async () => {
		await withHeld(async ({ pin, projectDir }) => {
			const target = ['--project-dir', projectDir, '--run', pin.runId];
			const tip = await git(projectDir, ['rev-parse', 'refs/heads/main']);
			const apply = (head: string, at = tip) =>
				answered([
					...target,
					...['--apply', '--head', head, '--expect-ref', `refs/heads/main=${at}`],
				]);
			expect(await answered(target)).toMatchObject({ code: 0, report: { ok: true } });
			const other = 'f'.repeat(40);
			expect((await apply(other)).report?.refusal).toBe('work-moved');
			expect((await apply(pin.head, other)).report?.refusal).toBe('project-moved');
			const lease = await acquireCheckoutLease({
				executionDir: projectDir,
				pid: process.pid,
				runId: 'other',
			});
			expect((await apply(pin.head)).report?.refusal).toBe('busy');
			if (lease.acquired) await lease.release();
			await commitFile(projectDir, 'moved.txt', 'main went on\n');
			const moved = await answered(target);
			expect(moved).toMatchObject({ code: 1, report: { refusal: 'project-moved' } });
		});
	});

	test('no other output is taken for an answer', () => {
		expect(parseLandReport('landed\n')).toBeUndefined();
		expect(parseLandReport('{"ok":true}')).toBeUndefined();
	});
});
