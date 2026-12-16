import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeSpecs } from '../../skills/dependency-updates/scripts/apply.ts';
import type { Candidate } from '../../skills/dependency-updates/scripts/classify.ts';
import { runDependencyUpdates } from '../../skills/dependency-updates/scripts/dependency-updates.ts';
import { runCommand, type Runner } from '../../skills/dependency-updates/scripts/outdated.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// A one-workspace project: an exact pin with an in-major update and a newer major, a caret range
// whose Update column differs from Latest, and a held TypeScript with a patch available.
const MANIFEST = {
	dependencies: { 'caret-pkg': '^2.0.0', 'left-pad': '1.0.0' },
	devDependencies: { typescript: '6.0.3' },
	name: 'fixture',
	scripts: { 'check-deps': 'x', 'smoke:qc:fast': 'x', test: 'x' },
};
const VERSIONS: Record<string, string[]> = {
	'caret-pkg': ['2.0.0', '2.3.0', '3.0.0'],
	'left-pad': ['1.0.0', '1.1.0', '1.2.0-rc.1', '2.0.0'],
	typescript: ['6.0.3', '6.0.4', '7.0.2'],
};
const TABLE = [
	'| Package          | Current | Update | Latest | Workspace |',
	'|------------------|---------|--------|--------|-----------|',
	'| caret-pkg        | 2.0.0   | 2.3.0  | 3.0.0  | fixture   |',
	'| left-pad         | 1.0.0   | 1.0.0  | 2.0.0  | fixture   |',
	'| typescript (dev) | 6.0.3   | 6.0.3  | 7.0.2  | fixture   |',
].join('\n');

function lockText(resolved: Record<string, string>): string {
	const packages = Object.entries(resolved)
		.map(([name, version]) => `    "${name}": ["${name}@${version}", "", {}, "sha"],`)
		.join('\n');
	return `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "name": "fixture", },\n  },\n  "packages": {\n${packages}\n  },\n}\n`;
}

/** What the fake `bun install` resolves: each spec's version, with optional overrides. */
function fakeInstall(dir: string, overrides: Record<string, string>): void {
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as typeof MANIFEST;
	const specs = { ...manifest.dependencies, ...manifest.devDependencies };
	const resolved = Object.fromEntries(
		Object.entries(specs).map(([name, spec]) => [
			name,
			overrides[name] ?? spec.replace(/^[\^~]/, ''),
		]),
	);
	writeFileSync(join(dir, 'bun.lock'), lockText(resolved));
}

interface Fake {
	calls: string[];
	run: Runner;
}

function fakeRunner(options: { overrides?: Record<string, string>; testCode?: number } = {}): Fake {
	const calls: string[] = [];
	const ok = (stdout: string): ReturnType<Runner> => ({ code: 0, stderr: '', stdout });
	const run: Runner = (cmd, cwd) => {
		const key = cmd.join(' ');
		if (cmd[0] === 'git') return runCommand(cmd, cwd);
		calls.push(key);
		if (key === 'bun outdated -r') return ok(TABLE);
		if (cmd[1] === 'info') return ok(JSON.stringify(VERSIONS[cmd[2] ?? ''] ?? []));
		if (key === 'bun audit --json') return ok('{}');
		if (key === 'bun install') {
			fakeInstall(cwd, options.overrides ?? {});
			return ok('');
		}
		if (key === 'bun run test') return { code: options.testCode ?? 0, stderr: '', stdout: '' };
		if (key === 'bun run check-deps' || key === 'bun run smoke:qc:fast') return ok('');
		throw new Error(`unexpected command ${key}`);
	};
	return { calls, run };
}

function git(dir: string, ...args: string[]): string {
	const result = runCommand(['git', ...args], dir);
	if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
	return result.stdout.trim();
}

function fixture(manifest: object = MANIFEST): { config: string; dir: string } {
	const base = testTempDirSync('depupd-apply-');
	const dir = join(base, 'project');
	mkdirSync(join(dir, '.git-no-hooks'), { recursive: true });
	writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
	writeFileSync(
		join(dir, 'bun.lock'),
		lockText({ 'caret-pkg': '2.0.0', 'left-pad': '1.0.0', typescript: '6.0.3' }),
	);
	writeFileSync(join(dir, '.gitignore'), '.git-no-hooks/\n');
	git(dir, 'init', '-q');
	for (const [key, value] of [
		['user.email', 'fixture@example.invalid'],
		['user.name', 'Fixture'],
		['core.hooksPath', '.git-no-hooks'],
		['commit.gpgsign', 'false'],
		['core.autocrlf', 'false'],
	]) {
		git(dir, 'config', key ?? '', value ?? '');
	}
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'init');
	const config = join(base, 'config.json');
	writeFileSync(
		config,
		JSON.stringify({
			dependencyHolds: { typescript: { reason: 'fleet hold', version: '6.0.3' } },
		}),
	);
	return { config, dir };
}

function run(
	dir: string,
	config: string,
	fake: Fake,
	apply: boolean,
	skips: string[] = [],
): { ok: boolean; report: string } {
	const result = runDependencyUpdates({
		apply,
		configPath: config,
		cwd: dir,
		includeMajor: false,
		now: new Date(2026, 11, 16),
		run: fake.run,
		skips,
	});
	return { ok: result.ok, report: readFileSync(result.path, 'utf8') };
}

const read = (dir: string, file: string): string => readFileSync(join(dir, file), 'utf8');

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
