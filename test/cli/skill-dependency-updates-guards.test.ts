import { resolveProjectDirInput } from 'aidd-shared/config/resolve';
import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveApp } from '../../skills/dependency-updates/scripts/holds.ts';
import { resolveChecks } from '../../skills/dependency-updates/scripts/validate.ts';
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

	test('hold drift refuses an apply that has no eligible update', () => {
		const { config, dir } = fixture(MANIFEST, { ...RESOLVED, typescript: '7.0.0' });
		const before = [read(dir, 'package.json'), read(dir, 'bun.lock')];
		const fake = fakeRunner();
		const { ok, report } = run(dir, config, fake, true, ['caret-pkg', 'left-pad']);
		expect(ok).toBe(false);
		expect([read(dir, 'package.json'), read(dir, 'bun.lock')]).toEqual(before);
		expect(fake.calls).not.toContain('bun install');
		expect(report).toContain('**Refused, nothing written:** a held package does not resolve');
		expect(report).not.toContain('no update to apply');
	});

	test('a matching hold reads as none', () => {
		const { config, dir } = fixture();
		expect(run(dir, config, fakeRunner(), false).report).toContain(
			'None: every held package resolves the version it is held at.',
		);
	});

	test('a staged report counts as a tree that was not clean, so nothing is committed', () => {
		const { config, dir } = fixture();
		mkdirSync(join(dir, '.aidd', 'reports'), { recursive: true });
		writeFileSync(join(dir, '.aidd', 'reports', 'old.md'), 'old\n');
		git(dir, 'add', '.aidd/reports/old.md');
		const { ok, report } = run(dir, config, fakeRunner(), true);
		expect(ok).toBe(false);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
		expect(report).toContain('**Not committed:** the tree had other changes before the apply.');
	});

	for (const file of ['bun.lock', 'package.json']) {
		test(`a passing check that rewrites the verified ${file} blocks the commit`, () => {
			const { config, dir } = fixture();
			const duringFastGate = (cwd: string): void => {
				writeFileSync(join(cwd, file), `${read(cwd, file)}\n`);
			};
			const { ok, report } = run(dir, config, fakeRunner({ duringFastGate }), true);
			expect(ok).toBe(false);
			expect(git(dir, 'log', '-1', '--format=%s')).toBe('init');
			expect(report).toContain(
				`**Not committed:** the install or checks rewrote ${file} after it was written or verified.`,
			);
		});
	}

	test('an install whose lifecycle script rewrites a written manifest blocks the commit', () => {
		const { config, dir } = fixture();
		const duringInstall = (cwd: string): void => {
			const manifest = JSON.parse(read(cwd, 'package.json'));
			manifest.scripts.test = 'echo skipped';
			writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest, null, '\t'));
		};
		const { ok, report } = run(dir, config, fakeRunner({ duringInstall }), true);
		expect(ok).toBe(false);
		expect(report).toContain('Resolutions: every bump reached its target');
		expect(report).toContain(
			'**Not committed:** the install or checks rewrote package.json after it was written or verified.',
		);
	});

	test("a commit the project's own hook changes is committed but flagged for review", () => {
		const { config, dir } = fixture();
		const hook = join(dir, '.git-no-hooks', 'pre-commit');
		writeFileSync(hook, '#!/bin/sh\nprintf "\\n" >> package.json\ngit add package.json\n');
		chmodSync(hook, 0o755);
		const { ok, report } = run(dir, config, fakeRunner(), true);
		expect(ok).toBe(false);
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('chore(deps): update 2 dependencies');
		expect(report).toContain(
			"**Review it:** the project's commit hooks changed package.json from the verified bytes.",
		);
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

	test('lint, typecheck and format-check scripts together stand in for a missing fast gate', () => {
		const scripts = { 'check:types': 'x', 'format:check': 'x', lint: 'x', test: 'x' };
		expect(resolveChecks(scripts).map((check) => check.cmd?.join(' '))).toEqual([
			'bun run lint',
			'bun run check:types',
			'bun run format:check',
			'bun run test',
		]);
		expect(resolveChecks({ lint: 'x', test: 'x' })[0]).toEqual({
			missing: 'no smoke:qc:fast, and no typecheck or format script to stand in for it',
			name: 'fast gate',
		});
		expect(
			resolveChecks({ ...scripts, 'smoke:qc:fast': 'x' }).map((check) => check.name),
		).toEqual(['fast gate', 'tests']);
	});
});
