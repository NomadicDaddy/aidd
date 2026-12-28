import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { CommandOutput } from '../../scripts/lib/advisory-audit/audit.ts';
import type { RunRecord } from '../../scripts/lib/advisory-audit/types.ts';

import { runAdvisoryAudit } from '../../scripts/advisory-audit.ts';
import { listDirectory } from '../../scripts/lib/advisory-audit/enumerate.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

const LOCK = [
	'{',
	'  "packages": {',
	'    "postcss": ["postcss@8.5.28", "", { "dependencies": { "source-map-js": "^1.2.1" } }, "sha512-a"],',
	'    "source-map-js": ["source-map-js@1.2.2", "", {}, "sha512-d"],',
	'  }',
	'}',
].join('\n');

const FINDING = JSON.stringify({
	'source-map-js': [
		{
			severity: 'high',
			title: 'event-loop denial of service',
			url: 'https://github.com/advisories/GHSA-68fv-2mgg-jv7q',
			vulnerable_versions: '>=1.0.0 <1.2.2',
		},
	],
});

const output = (stdout: string, exitCode: number): CommandOutput => ({
	exitCode,
	stderr: '',
	stdout,
	timedOut: false,
});

let base = '';

const OPERATOR_FILES = { 'acknowledged-holds.json': '[]', 'owners.json': '{}' };

async function operatorFiles(out: string): Promise<void> {
	await mkdir(out, { recursive: true });
	for (const [name, text] of Object.entries(OPERATOR_FILES))
		await writeFile(join(out, name), text);
}

afterEach(async () => {
	if (base) await removeTempTree(base);
});

async function latestRecord(out: string): Promise<RunRecord> {
	const names = (await readdir(join(out, 'runs'))).sort();
	return JSON.parse(await readFile(join(out, 'runs', names.at(-1) ?? ''), 'utf8')) as RunRecord;
}

// Roger's review of 154c0603 reproduced four ways the record could read clean when it was not;
// each is a case here, driven through the real run with an injected audit command.
describe('advisory audit run', () => {
	test('a LOCK-ONLY store stays reported after the audit goes clean, until the store is reinstalled', async () => {
		base = await testTempDir('aidd-advisory-run-');
		const root = join(base, 'root');
		const tree = join(root, 'app');
		const out = join(base, 'out');
		await operatorFiles(out);
		await mkdir(tree, { recursive: true });
		await writeFile(join(tree, 'bun.lock'), LOCK);
		const linked = join(
			tree,
			'node_modules',
			'.bun',
			'postcss@8.5.28',
			'node_modules',
			'source-map-js',
		);
		await mkdir(linked, { recursive: true });
		await writeFile(join(linked, 'package.json'), JSON.stringify({ version: '1.2.1' }));
		const common = { out, roots: [root], timeoutMs: 10 };

		// Run 1: the audit names the package and the store links the old version.
		expect(
			await runAdvisoryAudit({
				...common,
				now: new Date('2026-10-06T19:00:00Z'),
				runner: () => Promise.resolve(output(FINDING, 1)),
			}),
		).toBe(0);
		const first = await latestRecord(out);
		expect(first.trees[0]?.lockOnly.map((l) => l.package)).toEqual(['source-map-js']);

		// Run 2: the lock moved and the audit is clean, but nothing was reinstalled.
		expect(
			await runAdvisoryAudit({
				...common,
				now: new Date('2026-10-06T20:00:00Z'),
				runner: () => Promise.resolve(output('{}', 0)),
			}),
		).toBe(0);
		const second = await latestRecord(out);
		expect(second.trees[0]?.findings).toEqual([]);
		expect(second.trees[0]?.lockOnly.map((l) => l.package)).toEqual(['source-map-js']);
		expect(await readFile(join(out, 'latest.md'), 'utf8')).toContain(
			'**LOCK-ONLY**: source-map-js',
		);
		expect((await readFile(join(out, 'history.md'), 'utf8')).trim().split('\n')).toHaveLength(
			2,
		);
	});

	test('an unreadable root and a failed audit are UNSWEPT and exit 1, and close nothing', async () => {
		base = await testTempDir('aidd-advisory-run-unswept-');
		const root = join(base, 'root');
		const tree = join(root, 'app');
		const out = join(base, 'out');
		await operatorFiles(out);
		await mkdir(tree, { recursive: true });
		await writeFile(join(tree, 'bun.lock'), LOCK);
		const common = { out, timeoutMs: 10 };

		expect(
			await runAdvisoryAudit({
				...common,
				now: new Date('2026-10-06T19:00:00Z'),
				roots: [root],
				runner: () => Promise.resolve(output(FINDING, 1)),
			}),
		).toBe(0);

		// A configured root that does not exist is not "no npm surface".
		const missing = join(base, 'no-such-root');
		expect(
			await runAdvisoryAudit({
				...common,
				now: new Date('2026-10-06T20:00:00Z'),
				roots: [root, missing],
				runner: () => Promise.resolve(output('{}', 2)),
			}),
		).toBe(1);
		const record = await latestRecord(out);
		expect(record.unreadable).toEqual([missing]);
		expect(record.noSurface).toEqual([]);
		expect(record.trees[0]?.status).toBe('unswept');
		expect(record.trees[0]?.error).toContain('exited 2');
		const report = await readFile(join(out, 'latest.md'), 'utf8');
		expect(report).toContain(`UNSWEPT: ${missing} (unreadable), `);
		// The previous finding's tree is UNSWEPT now, so the finding is not re-checked, not closed.
		expect(report).toContain('## Closed since last report\n\nnone');
		expect(report).toContain('## Not re-checked (tree UNSWEPT or absent this run)\n\n- ');
	});

	// Roger (a430667b): second-resolution stamps let a same-second run overwrite the record its
	// history line pointed at. The name is reserved exclusively, so two runs keep two records.
	test('two runs in the same millisecond keep two records, each named by its own history line', async () => {
		base = await testTempDir('aidd-advisory-run-stamp-');
		const root = join(base, 'root');
		const out = join(base, 'out');
		await operatorFiles(out);
		await mkdir(join(root, 'app'), { recursive: true });
		await writeFile(join(root, 'app', 'bun.lock'), LOCK);
		const run = () =>
			runAdvisoryAudit({
				now: new Date('2026-10-06T19:00:00.000Z'),
				out,
				roots: [root],
				runner: () => Promise.resolve(output('{}', 0)),
				timeoutMs: 10,
			});
		expect(await run()).toBe(0);
		expect(await run()).toBe(0);
		expect((await readdir(join(out, 'runs'))).sort()).toEqual([
			'20261006T190000.000Z-1.json',
			'20261006T190000.000Z.json',
		]);
		const lines = (await readFile(join(out, 'history.md'), 'utf8')).trim().split('\n');
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain(`| record runs/20261006T190000.000Z.json | roots ${root} |`);
		expect(lines[1]).toContain('| record runs/20261006T190000.000Z-1.json |');
	});

	// Roger (c49e9d33 review): the baseline was the immediately previous record, so an UNSWEPT run
	// between two audits erased the LOCK-ONLY re-check and made a persisting finding read as new.
	test('an interrupted run between two audits neither loses the LOCK-ONLY re-check nor re-opens a finding', async () => {
		base = await testTempDir('aidd-advisory-run-baseline-');
		const root = join(base, 'root');
		const tree = join(root, 'app');
		const out = join(base, 'out');
		await operatorFiles(out);
		await mkdir(tree, { recursive: true });
		await writeFile(join(tree, 'bun.lock'), LOCK);
		const linked = join(tree, 'node_modules', '.bun', 'postcss@8.5.28', 'node_modules');
		await mkdir(join(linked, 'source-map-js'), { recursive: true });
		await writeFile(
			join(linked, 'source-map-js', 'package.json'),
			JSON.stringify({ version: '1.2.1' }),
		);
		const run = (hour: string, stdout: string, exitCode: number) =>
			runAdvisoryAudit({
				now: new Date(`2026-10-06T${hour}:00:00Z`),
				out,
				roots: [root],
				runner: () => Promise.resolve(output(stdout, exitCode)),
				timeoutMs: 10,
			});
		expect(await run('19', FINDING, 1)).toBe(0);
		expect(await run('20', '{}', 2)).toBe(1);
		expect(await run('21', '{}', 0)).toBe(0);
		const third = await latestRecord(out);
		expect(third.trees[0]?.lockOnly.map((l) => l.package)).toEqual(['source-map-js']);
		const lines = (await readFile(join(out, 'history.md'), 'utf8')).trim().split('\n');
		expect(lines[1]).toContain('| new 0 | closed 0 | not re-checked 1 |');
		expect(lines[2]).toContain('| new 0 | closed 1 | not re-checked 0 |');
	});

	test('a subtree that cannot be listed is UNSWEPT and exits 1, not no npm surface', async () => {
		base = await testTempDir('aidd-advisory-run-subtree-');
		const root = join(base, 'root');
		const out = join(base, 'out');
		await operatorFiles(out);
		await mkdir(join(root, 'locked', 'app'), { recursive: true });
		await writeFile(join(root, 'locked', 'app', 'bun.lock'), LOCK);
		const denied = join(root, 'locked');
		expect(
			await runAdvisoryAudit({
				list: (dir) =>
					dir === denied ? Promise.reject(new Error('EACCES')) : listDirectory(dir),
				now: new Date('2026-10-06T19:00:00Z'),
				out,
				roots: [root],
				runner: () => Promise.resolve(output('{}', 0)),
				timeoutMs: 10,
			}),
		).toBe(1);
		const record = await latestRecord(out);
		expect(record).toMatchObject({ noSurface: [], trees: [], unreadable: [denied] });
		expect(await readFile(join(out, 'latest.md'), 'utf8')).toContain(
			`UNSWEPT: ${denied} (unreadable).`,
		);
	});

	test('a folder with a history but without one of its files stops before anything is written', async () => {
		base = await testTempDir('aidd-advisory-run-inputs-');
		const out = join(base, 'out');
		const run = () =>
			runAdvisoryAudit({
				now: new Date('2026-10-06T19:00:00Z'),
				out,
				roots: [],
				runner: () => Promise.resolve(output('{}', 0)),
				timeoutMs: 10,
			});

		// A first run has no history, so both files count as empty, and the report says so once.
		expect(await run()).toBe(0);
		const first = await readFile(join(out, 'latest.md'), 'utf8');
		expect(first.split('First run into this folder')).toHaveLength(2);
		const history = await readFile(join(out, 'history.md'), 'utf8');
		await expect(run()).rejects.toThrow(
			/missing owners\.json .* and acknowledged-holds\.json/u,
		);

		for (const lost of Object.keys(OPERATOR_FILES)) {
			await operatorFiles(out);
			await rm(join(out, lost));
			await expect(run()).rejects.toThrow(`is missing ${lost} `);
		}
		expect(await readFile(join(out, 'latest.md'), 'utf8')).toBe(first);
		expect(await readFile(join(out, 'history.md'), 'utf8')).toBe(history);
		expect(await readdir(join(out, 'runs'))).toHaveLength(1);

		await operatorFiles(out);
		expect(await run()).toBe(0);
		expect(await readFile(join(out, 'latest.md'), 'utf8')).not.toContain('First run');

		await writeFile(join(out, 'owners.json'), '[]');
		await expect(run()).rejects.toThrow('owners.json: expected an object');
		await operatorFiles(out);
		await writeFile(join(out, 'acknowledged-holds.json'), '[{}]');
		await expect(run()).rejects.toThrow('entry 0 is not a hold');
	});
});
