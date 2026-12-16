import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeSpecs } from '../../skills/dependency-updates/scripts/apply.ts';
import type { Candidate } from '../../skills/dependency-updates/scripts/classify.ts';
import {
	fakeRunner,
	fixture,
	git,
	MANIFEST,
	read,
	run,
} from '../_helpers/dependency-updates-fixture.ts';

describe('dependency-updates: dry run and apply', () => {
	test('a dry run proposes, holds and skips, and leaves the manifest and lockfile byte-identical', () => {
		const { config, dir } = fixture();
		const before = [read(dir, 'package.json'), read(dir, 'bun.lock')];
		const { ok, report } = run(dir, config, fakeRunner(), false);
		expect(ok).toBe(true);
		expect([read(dir, 'package.json'), read(dir, 'bun.lock')]).toEqual(before);
		expect(report).toContain(
			'| left-pad | package.json | 1.0.0 | 1.0.0 | 1.1.0 | minor | 1.1.0 |',
		);
		expect(report).toContain(
			'| caret-pkg | package.json | ^2.0.0 | 2.0.0 | 2.3.0 | minor | ^2.3.0 |',
		);
		expect(report).toContain(
			'| typescript | package.json | 6.0.3 | 6.0.3 | held at 6.0.3: fleet hold |',
		);
		expect(report).toContain('| left-pad | package.json | 1.0.0 | 1.0.0 | 2.0.0 | 1.1.0 |');
		expect(report).toContain('**Audit completed, none found**');
	});

	test('an apply on a clean tree with every check passing makes one chore(deps) commit of exactly what it wrote', () => {
		const { config, dir } = fixture();
		const fake = fakeRunner();
		const { ok, report } = run(dir, config, fake, true);
		expect(ok).toBe(true);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('chore(deps): update 2 dependencies');
		expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([
			'bun.lock',
			'package.json',
		]);
		expect(JSON.parse(read(dir, 'package.json'))).toMatchObject({
			dependencies: { 'caret-pkg': '^2.3.0', 'left-pad': '1.1.0' },
			devDependencies: { typescript: '6.0.3' },
		});
		expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe(
			'?? .aidd/reports/dependency-updates-2026-12-16.md',
		);
		expect(fake.calls.filter((call) => call.startsWith('bun run '))).toEqual([
			'bun run check-deps',
			'bun run smoke:qc:fast',
			'bun run test',
		]);
		expect(report).toContain('**Committed** as');
	});

	test('a required test failing after the fast gate passes leaves the bump uncommitted', () => {
		const { config, dir } = fixture();
		const { ok, report } = run(dir, config, fakeRunner({ testCode: 1 }), true);
		expect(ok).toBe(false);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
		expect(JSON.parse(read(dir, 'package.json')).dependencies['left-pad']).toBe('1.1.0');
		expect(report).toContain('| fast gate | `bun run smoke:qc:fast` | passed (exit 0) |');
		expect(report).toContain('**Not committed:** tests failed.');
		expect(report).toContain('chore(deps): update 2 dependencies');
	});

	for (const file of ['package.json', 'bun.lock']) {
		test(`a pre-edited ${file} refuses the apply with nothing written`, () => {
			const { config, dir } = fixture();
			writeFileSync(join(dir, file), `${read(dir, file)}\n`);
			const before = [read(dir, 'package.json'), read(dir, 'bun.lock')];
			const fake = fakeRunner();
			const { ok, report } = run(dir, config, fake, true);
			expect(ok).toBe(false);
			expect([read(dir, 'package.json'), read(dir, 'bun.lock')]).toEqual(before);
			expect(fake.calls).not.toContain('bun install');
			expect(report).toContain(
				`**Refused, nothing written:** these files the apply would write were already modified: ${file}.`,
			);
		});
	}

	test('a bump that misses its target, or a held package that moves, reads as failed', () => {
		const cases = [
			{
				line: 'caret-pkg in fixture resolved 2.2.0, not 2.3.0',
				overrides: { 'caret-pkg': '2.2.0' },
			},
			{
				line: 'held typescript in fixture moved from 6.0.3 to 6.0.4',
				overrides: { typescript: '6.0.4' },
			},
		];
		for (const { line, overrides } of cases) {
			const { config, dir } = fixture();
			const { ok, report } = run(dir, config, fakeRunner({ overrides }), true);
			expect(ok).toBe(false);
			expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
			expect(report).toContain(line);
			expect(report).toContain(
				'**Not committed:** a resolution did not match its target or hold.',
			);
		}
	});

	test('other changes in the tree allow the apply but not the commit', () => {
		const { config, dir } = fixture();
		writeFileSync(join(dir, 'notes.txt'), 'work in progress\n');
		const { ok, report } = run(dir, config, fakeRunner(), true);
		expect(ok).toBe(false);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
		expect(report).toContain('**Not committed:** the tree had other changes before the apply.');
	});

	test('--skip holds a package for this run only', () => {
		const { config, dir } = fixture();
		const { ok, report } = run(dir, config, fakeRunner(), true, ['caret-pkg']);
		expect(ok).toBe(true);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('chore(deps): update 1 dependency');
		expect(JSON.parse(read(dir, 'package.json')).dependencies['caret-pkg']).toBe('^2.0.0');
		expect(report).toContain('held: skipped for this run (--skip)');
	});

	test('a project with no fast gate gets the bump in the tree but no commit', () => {
		const { config, dir } = fixture({ ...MANIFEST, scripts: { test: 'x' } });
		const { ok, report } = run(dir, config, fakeRunner(), true);
		expect(ok).toBe(false);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
		expect(report).toContain('**Not committed:** fast gate missing.');
	});

	test('an edit that cannot be made cleanly stops before anything is written', () => {
		const { dir } = fixture();
		const twice = { ...MANIFEST, peerDependencies: { 'left-pad': '1.0.0' } };
		writeFileSync(join(dir, 'package.json'), JSON.stringify(twice));
		const update = {
			manifestPath: 'package.json',
			name: 'left-pad',
			newSpec: '1.1.0',
			spec: '1.0.0',
		} as Candidate;
		const caret = {
			manifestPath: 'package.json',
			name: 'caret-pkg',
			newSpec: '^2.3.0',
			spec: '^2.0.0',
		} as Candidate;
		expect(() => writeSpecs(dir, [caret, update])).toThrow(/found 2; nothing was written/);
		expect(read(dir, 'package.json')).toBe(JSON.stringify(twice));
	});
});
