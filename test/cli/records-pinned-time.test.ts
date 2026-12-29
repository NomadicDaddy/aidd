import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runRecordsCommand } from '../../cli/src/commands/records.ts';
import { projectState, recordsProject } from '../_helpers/records-project.ts';

// records-check-only-shows-values-and-pins-time criteria 2 to 4. The check and the apply run at
// different clock times, as a reviewed preview and its later apply do, so a matching after hash
// proves --at pinned every stamp; each control without --at shows the same pair differ.

const FINDING = 'remediation-20261201-say-what-failed';
const SPEC =
	'1. Verify the grid lists every note.\n2. Verify a note opens in the editor.\n3. Verify a failed save names the note.';

let spies: { mockRestore: () => void }[] = [];
afterEach(() => {
	for (const spy of spies) spy.mockRestore();
	spies = [];
});

/** Run the command at `clock`, returning its exit code and everything it printed. */
async function run(argv: string[], clock: string): Promise<{ code: number; out: string }> {
	const lines: string[] = [];
	const capture = (...parts: unknown[]): void => void lines.push(parts.join(' '));
	spies = [
		spyOn(console, 'log').mockImplementation(capture),
		spyOn(console, 'error').mockImplementation(capture),
	];
	const code = await runRecordsCommand(argv, () => new Date(clock));
	for (const spy of spies) spy.mockRestore();
	spies = [];
	return { code, out: lines.join('\n') };
}

const afters = (out: string): string[] =>
	[...out.matchAll(/^ {4}after {2}(\S+)$/gmu)].map((match) => match[1] ?? '');

/** The flags the check's "to apply, add:" line names. */
function applyFlags(out: string): string[] {
	const line = out.split('\n').find((text) => text.includes('to apply, add: '));
	return (line ?? '').split('to apply, add: ')[1]?.split(' ') ?? [];
}

/** Check at one clock time, apply at a later one, and return both runs' after hashes. */
async function checkThenApply(
	argv: string[],
	clocks: [string, string],
): Promise<{ applied: string[]; checked: string[]; out: string }> {
	const check = await run(argv, clocks[0]);
	expect(check.code).toBe(0);
	// As the check says: the same command, keeping any --at, plus the flags it names.
	const apply = await run([...argv, ...applyFlags(check.out)], clocks[1]);
	expect(apply.code).toBe(0);
	return { applied: afters(apply.out), checked: afters(check.out), out: check.out };
}

async function operations(): Promise<Record<'change' | 'close' | 'fold', string[]>> {
	const project = await recordsProject();
	const specFile = join(project, 'spec.txt');
	await writeFile(specFile, SPEC);
	const base = ['--project-dir', project];
	return {
		change: ['change', ...base, '--feature', 'pin-notes', '--note', 'Pinned.'],
		close: [
			'close',
			...base,
			'--feature',
			'pin-notes',
			'--commit',
			'e7d331e',
			'--note',
			'Done.',
		],
		fold: [
			'fold',
			...base,
			'--finding',
			FINDING,
			'--into',
			'notes-grid',
			'--spec-file',
			specFile,
		],
	};
}

/** The operation's arguments with an --at time. */
const pinned = (argv: string[], at: string): string[] => [...argv, '--at', at];

describe('aidd records --at', () => {
	for (const operation of ['change', 'close'] as const) {
		test(`${operation}: check and apply print the same after hashes, later clock or not`, async () => {
			const argv = (await operations())[operation];
			const at = '2026-12-07T11:58:00.000Z';
			const run1 = await checkThenApply(pinned(argv, at), [
				'2026-12-07T12:00:00.000Z',
				'2026-12-07T12:05:00.000Z',
			]);
			expect(run1.checked.length).toBeGreaterThan(0);
			expect(run1.applied).toEqual(run1.checked);
			expect(applyFlags(run1.out)).not.toContain('--at');
			expect(run1.out).toContain(
				`and keep --at ${at}, the time these hashes were stamped with`,
			);
		});

		test(`${operation}: without --at the same pair gives different after hashes`, async () => {
			const argv = (await operations())[operation];
			const run1 = await checkThenApply(argv, [
				'2026-12-07T12:00:00.000Z',
				'2026-12-07T12:05:00.000Z',
			]);
			expect(run1.applied).not.toEqual(run1.checked);
		});
	}

	test('fold: a pinned check and apply across UTC midnight match, archived by the --at time', async () => {
		const argv = (await operations()).fold;
		const at = '2026-12-07T23:59:59.000Z';
		const run1 = await checkThenApply(pinned(argv, at), [
			'2026-12-07T23:59:59.500Z',
			'2026-12-08T00:00:30.000Z',
		]);
		expect(run1.applied).toEqual(run1.checked);
	});

	test('fold: without --at a check and apply across UTC midnight differ', async () => {
		const argv = (await operations()).fold;
		const run1 = await checkThenApply(argv, [
			'2026-12-07T23:59:59.500Z',
			'2026-12-08T00:00:30.000Z',
		]);
		expect(run1.applied).not.toEqual(run1.checked);
	});

	test('fold: a pinned archive folder that already exists is refused, and every folder stays', async () => {
		const argv = (await operations()).fold;
		const project = argv[2] ?? '';
		const folder = '2026-12-07T120000000Z-fold-remediation-20261201-say-what-failed';
		for (const name of [folder, '2026-12-06-fold-another']) {
			const kept = join(project, '.aidd', 'reports', 'records', name);
			await mkdir(kept, { recursive: true });
			await writeFile(join(kept, 'manifest.json'), name);
		}
		const before = await projectState(project);
		const result = await run(
			[...pinned(argv, '2026-12-07T12:00:00.000Z'), '--apply'],
			'2026-12-07T12:01:00.000Z',
		);
		expect(result.code).toBe(1);
		expect(result.out).toContain(`REFUSED: .aidd/reports/records/${folder} already exists`);
		expect(await projectState(project)).toEqual(before);
	});

	test('a time without milliseconds stamps as the same time with .000Z', async () => {
		const argv = (await operations()).change;
		const clock = '2026-12-07T12:00:00.000Z';
		const short = await run(pinned(argv, '2026-12-07T11:00:00Z'), clock);
		const long = await run(pinned(argv, '2026-12-07T11:00:00.000Z'), clock);
		expect(afters(short.out)).toEqual(afters(long.out));
		expect(short.out).toContain('updatedAt = "2026-12-07T11:00:00.000Z"');
	});

	test.each([
		['2026-02-30T00:00:00Z', 'takes a UTC time'],
		['2026-12-07T11:00:00+01:00', 'takes a UTC time'],
		['2026-12-07', 'takes a UTC time'],
		['2026-12-07T12:00:01.000Z', 'is later than the clock'],
	])('--at %s is refused as a usage error', async (at, message) => {
		const argv = (await operations()).change;
		const result = await run(pinned(argv, at), '2026-12-07T12:00:00.000Z');
		expect(result.code).toBe(2);
		expect(result.out).toContain(message);
	});

	test('a single-record change with a short note prints under one Room post', async () => {
		const argv = (await operations()).change;
		const result = await run(argv, '2026-12-07T12:00:00.000Z');
		expect(result.out).toContain('notes = ["Pinned."]');
		expect(Buffer.byteLength(result.out)).toBeLessThan(4096);
	});

	test('--help describes the values and --at', async () => {
		const result = await run(['--help'], '2026-12-07T12:00:00.000Z');
		expect(result.out).toContain('every changed field with its whole new value');
		expect(result.out).toContain('--at <YYYY-MM-DDTHH:MM:SS[.sss]Z>');
	});
});
