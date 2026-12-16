import { resolveProjectDirInput } from 'aidd-shared/config/resolve';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveApp } from '../../skills/dependency-updates/scripts/holds.ts';
import {
	fakeRunner,
	fixture,
	git,
	MANIFEST,
	read,
	RESOLVED,
	run,
} from '../_helpers/dependency-updates-fixture.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// The failures R23 named (Roger #100482, Morticia #100483), each reproduced and held shut.
describe('dependency-updates: guards', () => {
	test('a hold whose version the project no longer resolves is reported, and an apply refuses', () => {
		const { config, dir } = fixture(MANIFEST, { ...RESOLVED, typescript: '7.0.0' });
		const dry = run(dir, config, fakeRunner(), false);
		expect(dry.report).toContain(
			'- **typescript in fixture is held at 6.0.3 but resolves 7.0.0.**',
		);
		const before = [read(dir, 'package.json'), read(dir, 'bun.lock')];
		const fake = fakeRunner();
		const { ok, report } = run(dir, config, fake, true);
		expect(ok).toBe(false);
		expect([read(dir, 'package.json'), read(dir, 'bun.lock')]).toEqual(before);
		expect(fake.calls).not.toContain('bun install');
		expect(report).toContain('**Refused, nothing written:** a held package does not resolve');
	});

	test('a matching hold reads as none', () => {
		const { config, dir } = fixture();
		expect(run(dir, config, fakeRunner(), false).report).toContain(
			'None: every held package resolves the version it is held at.',
		);
	});

	test('a staged report is not swept into the dependency commit', () => {
		const { config, dir } = fixture();
		mkdirSync(join(dir, '.aidd', 'reports'), { recursive: true });
		writeFileSync(join(dir, '.aidd', 'reports', 'old.md'), 'old\n');
		git(dir, 'add', '.aidd/reports/old.md');
		const { ok } = run(dir, config, fakeRunner(), true);
		expect(ok).toBe(true);
		expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([
			'bun.lock',
			'package.json',
		]);
		expect(git(dir, 'diff', '--cached', '--name-only')).toBe('.aidd/reports/old.md');
	});

	test('a file a check changes or stages blocks the commit and is named', () => {
		const { config, dir } = fixture();
		const duringFastGate = (cwd: string): void => {
			writeFileSync(join(cwd, 'formatted.ts'), 'export {};\n');
			git(cwd, 'add', 'formatted.ts');
		};
		const { ok, report } = run(dir, config, fakeRunner({ duringFastGate }), true);
		expect(ok).toBe(false);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
		expect(report).toContain(
			'**Not committed:** the checks changed files outside the update: formatted.ts.',
		);
	});

	test('a project with no test script is unresolved, so the bump is not committed', () => {
		const { config, dir } = fixture({ ...MANIFEST, scripts: { 'smoke:qc:fast': 'x' } });
		const fake = fakeRunner();
		const { ok, report } = run(dir, config, fake, true);
		expect(ok).toBe(false);
		expect(fake.calls).toContain('bun run smoke:qc:fast');
		expect(report).toContain(
			'| tests | `no test script; run its documented tests by hand` | missing |',
		);
		expect(report).toContain('**Not committed:** tests missing.');
	});

	test('[app] resolves exactly as resolveProjectDirInput does', () => {
		const root = testTempDirSync('depupd-parity-');
		mkdirSync(join(root, 'app'));
		writeFileSync(join(root, 'app', 'package.json'), '{}');
		const cwd = process.cwd();
		for (const raw of [
			'app',
			join(root, 'app'),
			'.',
			'./scaffolding/frontend',
			'scaffolding/frontend',
		]) {
			expect(resolveApp(raw, cwd, root)).toBe(resolveProjectDirInput(raw, root) ?? '');
		}
	});
});
