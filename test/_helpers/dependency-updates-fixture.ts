// A temp git project and a fake bun runner for the dependency-updates apply tests. Git runs for
// real; bun outdated, info, audit, install and the checks are faked.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { runDependencyUpdates } from '../../skills/dependency-updates/scripts/dependency-updates.ts';
import { runCommand, type Runner } from '../../skills/dependency-updates/scripts/outdated.ts';
import { testTempDirSync } from './temp.ts';

// A one-workspace project: an exact pin with an in-major update and a newer major, a caret range
// whose Update column differs from Latest, and a held TypeScript with a patch available.
export const MANIFEST = {
	dependencies: { 'caret-pkg': '^2.0.0', 'left-pad': '1.0.0' },
	devDependencies: { typescript: '6.0.3' },
	name: 'fixture',
	scripts: { 'check-deps': 'x', 'smoke:qc:fast': 'x', test: 'x' },
};
export const VERSIONS: Record<string, string[]> = {
	'caret-pkg': ['2.0.0', '2.3.0', '3.0.0'],
	'left-pad': ['1.0.0', '1.1.0', '1.2.0-rc.1', '2.0.0'],
	typescript: ['6.0.3', '6.0.4', '7.0.2'],
};
export const TABLE = [
	'| Package          | Current | Update | Latest | Workspace |',
	'|------------------|---------|--------|--------|-----------|',
	'| caret-pkg        | 2.0.0   | 2.3.0  | 3.0.0  | fixture   |',
	'| left-pad         | 1.0.0   | 1.0.0  | 2.0.0  | fixture   |',
	'| typescript (dev) | 6.0.3   | 6.0.3  | 7.0.2  | fixture   |',
].join('\n');

export function lockText(resolved: Record<string, string>): string {
	const packages = Object.entries(resolved)
		.map(([name, version]) => `    "${name}": ["${name}@${version}", "", {}, "sha"],`)
		.join('\n');
	return `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "name": "fixture", },\n  },\n  "packages": {\n${packages}\n  },\n}\n`;
}

/** What the fake `bun install` resolves: each spec's version, with optional overrides. */
export function fakeInstall(dir: string, overrides: Record<string, string>): void {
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

export interface Fake {
	calls: string[];
	run: Runner;
}

/** Fake bun: install resolves each spec (or an override); duringFastGate runs inside the fast gate. */
export interface FakeOptions {
	duringFastGate?: (cwd: string) => void;
	duringInstall?: (cwd: string) => void;
	overrides?: Record<string, string>;
	testCode?: number;
}

export function fakeRunner(options: FakeOptions = {}): Fake {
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
			options.duringInstall?.(cwd);
			return ok('');
		}
		if (key === 'bun run test') return { code: options.testCode ?? 0, stderr: '', stdout: '' };
		if (key === 'bun run smoke:qc:fast') options.duringFastGate?.(cwd);
		if (key === 'bun run check-deps' || key === 'bun run smoke:qc:fast') return ok('');
		throw new Error(`unexpected command ${key}`);
	};
	return { calls, run };
}

export function git(dir: string, ...args: string[]): string {
	const result = runCommand(['git', ...args], dir);
	if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
	return result.stdout.trim();
}

export const RESOLVED = { 'caret-pkg': '2.0.0', 'left-pad': '1.0.0', typescript: '6.0.3' };

export function fixture(
	manifest: object = MANIFEST,
	resolved: Record<string, string> = RESOLVED,
): { config: string; dir: string } {
	const base = testTempDirSync('depupd-apply-');
	const dir = join(base, 'project');
	mkdirSync(join(dir, '.git-no-hooks'), { recursive: true });
	writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
	writeFileSync(join(dir, 'bun.lock'), lockText(resolved));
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

export function run(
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

export const read = (dir: string, file: string): string => readFileSync(join(dir, file), 'utf8');
